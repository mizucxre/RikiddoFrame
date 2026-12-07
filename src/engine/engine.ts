// Движок превью: держит видео/аудио-элементы в синхроне с плейхедом и рисует кадр на холст.
import type { Asset, Clip, ComponentDef, Project } from '../types';
import { useStore } from '../state/store';
import { projectDuration } from '../state/ops';
import { clipBox, clipGain, drawClip, drawFrame, type FrameSources } from './draw';
import { componentHost } from './sandbox';
import { clipWindow } from './transitions';

interface MediaEntry {
  el: HTMLVideoElement | HTMLAudioElement;
  assetId: string;
  gain: GainNode | null;
  wantSeek: number | null;
}

interface CompEntry {
  key: string;
  t: number;
  bitmap: ImageBitmap | null;
  busy: boolean;
  next: { key: string; t: number } | null;
}

/** Слой клипа, пропущенный через эффекты */
interface FxEntry {
  t: number;
  project: Project | null;
  version: number;
  bitmap: ImageBitmap | null;
  busy: boolean;
  failed: boolean;
  canvas: OffscreenCanvas | null;
}

const PRELOAD_AHEAD = 2;
const MAX_IDLE = 6;

const valuesKey = new WeakMap<ComponentDef, string>();
function compKey(def: ComponentDef, scale: number): string {
  let k = valuesKey.get(def);
  if (k === undefined) {
    k = `${def.code}\u0000${JSON.stringify(def.values)}`;
    valuesKey.set(def, k);
  }
  return `${k}\u0000${scale.toFixed(3)}`;
}

export class Engine {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private raf = 0;
  private dirty = true;
  private playPerf = 0;
  private playTime = 0;
  private lastTime = -1;
  private lastHover: number | null = null;
  private audioCtx: AudioContext | null = null;
  private media = new Map<string, MediaEntry>();
  private idle: MediaEntry[] = [];
  private images = new Map<string, HTMLImageElement>();
  private comp = new Map<string, CompEntry>();
  private fx = new Map<string, FxEntry>();
  /** Растёт, когда меняется содержимое исходников (новый кадр видео, догрузилась картинка) */
  private mediaVersion = 0;
  private frameCount = 0;

  private sources: FrameSources = {
    video: (clip) => {
      const m = this.media.get(clip.id);
      const el = m?.el as HTMLVideoElement | undefined;
      return el && el.readyState >= 2 && el.videoWidth > 0 ? el : null;
    },
    image: (asset) => this.image(asset),
    component: (clip, lt) => this.component(clip, lt),
    layer: (clip, t) => this.layer(clip, t),
  };

  /** Окно, в котором сейчас живёт холст превью (панель может быть вынесена в отдельное окно) */
  private win: Window = window;

  attach(canvas: HTMLCanvasElement | null) {
    if (this.raf) this.win.cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
    this.win = canvas?.ownerDocument.defaultView ?? window;
    this.dirty = true;
    if (canvas) this.raf = this.win.requestAnimationFrame(this.loop);
  }

  invalidate = () => {
    this.dirty = true;
  };

  /** Кадр видео бывает готов чуть позже события — перерисовываем ещё пару раз */
  private bump = () => {
    this.mediaVersion++;
    this.dirty = true;
    setTimeout(this.invalidate, 60);
    setTimeout(this.invalidate, 250);
  };

  play() {
    const s = useStore.getState();
    const dur = projectDuration(s.project);
    if (dur <= 0) return;
    let t = s.time;
    if (t >= dur - 1 / s.project.fps) t = 0;
    try {
      if (!this.audioCtx) this.audioCtx = new AudioContext();
      void this.audioCtx.resume();
    } catch {
      this.audioCtx = null;
    }
    this.playPerf = performance.now();
    this.playTime = t;
    this.lastTime = t;
    useStore.setState({ playing: true, time: t });
  }

  pause() {
    if (!useStore.getState().playing) return;
    const p = useStore.getState().project;
    // после паузы встаём ровно на кадр
    const t = Math.round(useStore.getState().time * p.fps) / p.fps;
    this.lastTime = t;
    useStore.setState({ playing: false, time: t });
    this.dirty = true;
  }

  toggle() {
    useStore.getState().playing ? this.pause() : this.play();
  }

  seek(t: number) {
    const s = useStore.getState();
    // плейхед можно поставить и за концом последнего клипа — например, чтобы добавить что-то дальше
    const next = Math.min(Math.max(0, t), projectDuration(s.project) + 3600);
    // явный переход важнее наведения: показываем кадр плейхеда, пока мышь снова не сдвинется
    useStore.setState({ time: next, hoverTime: null });
    this.dirty = true;
  }

  private loop = () => {
    this.raf = this.win.requestAnimationFrame(this.loop);
    const s = useStore.getState();
    const p = s.project;
    let t = s.time;
    if (s.playing) {
      if (t !== this.lastTime) {
        // плейхед передвинули извне во время воспроизведения
        this.playPerf = performance.now();
        this.playTime = t;
      }
      t = this.playTime + (performance.now() - this.playPerf) / 1000;
      const dur = projectDuration(p);
      if (t >= dur) {
        t = dur;
        this.lastTime = t;
        useStore.setState({ time: t, playing: false });
      } else {
        this.lastTime = t;
        useStore.setState({ time: t });
      }
    } else if (t !== this.lastTime) {
      this.lastTime = t;
      this.dirty = true;
    }
    const playing = useStore.getState().playing;
    // на паузе превью может показывать момент под указателем мыши (просмотр по наведению)
    const hover = playing ? null : s.hoverTime;
    if (hover !== this.lastHover) {
      this.lastHover = hover;
      this.dirty = true;
    }
    const shown = hover ?? t;
    this.syncMedia(p, shown, playing);
    if (playing || this.dirty) {
      this.dirty = false;
      this.render(p, shown);
    }
    if (++this.frameCount % 240 === 0) this.prune(p);
  };

  private render(p: Project, t: number) {
    const { canvas, ctx } = this;
    if (!canvas || !ctx || !canvas.width || !canvas.height) return;
    const scale = canvas.width / p.width;
    ctx.setTransform(canvas.width / p.width, 0, 0, canvas.height / p.height, 0, 0);
    drawFrame(ctx, p, t, this.sources, { pxScale: scale });
  }

  // ---------- картинки ----------

  private image(a: Asset): HTMLImageElement | null {
    let img = this.images.get(a.id);
    if (!img) {
      img = new Image();
      img.onload = this.bump;
      img.src = a.url;
      this.images.set(a.id, img);
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  // ---------- элементы из кода ----------

  private component(c: Clip, lt: number): CanvasImageSource | null {
    const def = c.component;
    const canvas = this.canvas;
    if (!def || !canvas) return null;
    const p = useStore.getState().project;
    const scale = Math.min(1, canvas.width / p.width);
    const key = compKey(def, scale);
    let e = this.comp.get(c.id);
    if (!e) {
      e = { key: '', t: NaN, bitmap: null, busy: false, next: null };
      this.comp.set(c.id, e);
    }
    if (e.key !== key || e.t !== lt) this.requestComponent(c.id, def, e, key, lt, c.in + c.duration, p.width, p.height, scale);
    return e.bitmap;
  }

  private requestComponent(id: string, def: ComponentDef, e: CompEntry, key: string, t: number, dur: number, W: number, H: number, scale: number) {
    if (e.busy) {
      e.next = { key, t };
      return;
    }
    e.busy = true;
    e.next = null;
    componentHost
      .render({ code: def.code, t, dur, params: def.values, W, H, scale })
      .then((bmp) => {
        e.bitmap?.close();
        e.bitmap = bmp;
        useStore.getState().setComponentError(id, null);
      })
      .catch((err: Error) => {
        e.bitmap?.close();
        e.bitmap = null;
        useStore.getState().setComponentError(id, err.message);
      })
      .finally(() => {
        e.key = key;
        e.t = t;
        e.busy = false;
        this.mediaVersion++;
        this.dirty = true;
      });
  }

  // ---- эффекты кодом ----

  private layer(c: Clip, t: number): CanvasImageSource | null | undefined {
    if (!this.canvas || !c.effects?.length) return undefined;
    const p = useStore.getState().project;
    let e = this.fx.get(c.id);
    if (!e) {
      e = { t: NaN, project: null, version: -1, bitmap: null, busy: false, failed: false, canvas: null };
      this.fx.set(c.id, e);
    }
    const fresh = e.t === t && e.project === p && e.version === this.mediaVersion;
    if (!fresh && !e.busy) this.requestLayer(c, e, p, t);
    if (e.failed && !e.busy) return undefined;
    return e.bitmap;
  }

  private requestLayer(c: Clip, e: FxEntry, p: Project, t: number) {
    const canvas = this.canvas!;
    const scale = Math.min(1, canvas.width / p.width);
    const w = Math.max(2, Math.round(p.width * scale)), h = Math.max(2, Math.round(p.height * scale));
    if (!e.canvas || e.canvas.width !== w || e.canvas.height !== h) e.canvas = new OffscreenCanvas(w, h);
    const lctx = e.canvas.getContext('2d')!;
    lctx.setTransform(w / p.width, 0, 0, h / p.height, 0, 0);
    lctx.clearRect(0, 0, p.width, p.height);
    // исходник клипа ещё не готов — попробуем на следующем кадре
    if (!drawClip(lctx, p, c, t, clipBox(p, c, t), this.sources, { pxScale: scale }, true)) return;
    const version = this.mediaVersion;
    e.busy = true;
    componentHost
      .effect({
        chain: c.effects!.map((f) => ({ code: f.code, params: f.values })),
        bitmap: e.canvas.transferToImageBitmap(),
        t: c.in + (t - c.start),
        dur: c.in + c.duration,
        W: p.width,
        H: p.height,
        scale,
      })
      .then((bmp) => {
        e.bitmap?.close();
        e.bitmap = bmp;
        e.failed = false;
        useStore.getState().setComponentError(c.id, null);
      })
      .catch((err: Error) => {
        e.failed = true;
        useStore.getState().setComponentError(c.id, err.message);
      })
      .finally(() => {
        e.t = t;
        e.project = p;
        e.version = version;
        e.busy = false;
        this.dirty = true;
      });
  }

  // ---------- видео и звук ----------

  private createMedia(c: Clip, a: Asset): MediaEntry {
    const reuse = this.idle.findIndex((m) => m.assetId === a.id && (m.el instanceof HTMLVideoElement) === (c.type === 'video'));
    if (reuse >= 0) {
      const [m] = this.idle.splice(reuse, 1);
      this.media.set(c.id, m);
      return m;
    }
    const el = c.type === 'video' ? document.createElement('video') : document.createElement('audio');
    el.preload = 'auto';
    el.src = a.url;
    if (el instanceof HTMLVideoElement) el.playsInline = true;
    const m: MediaEntry = { el, assetId: a.id, gain: null, wantSeek: null };
    el.addEventListener('seeked', () => {
      if (m.wantSeek !== null) {
        const want = m.wantSeek;
        m.wantSeek = null;
        if (Math.abs(el.currentTime - want) > 0.001) el.currentTime = want;
      }
      this.bump();
    });
    el.addEventListener('loadeddata', this.bump);
    el.addEventListener('canplay', this.bump);
    if (el instanceof HTMLVideoElement && 'requestVideoFrameCallback' in el) {
      // перерисовываем превью каждый раз, когда декодер отдаёт новый кадр
      const onFrame = () => {
        this.mediaVersion++;
        this.dirty = true;
        if (el.src) el.requestVideoFrameCallback(onFrame);
      };
      el.requestVideoFrameCallback(onFrame);
    }
    if (this.audioCtx && (a.hasAudio || c.type === 'audio')) {
      try {
        const node = this.audioCtx.createMediaElementSource(el);
        m.gain = this.audioCtx.createGain();
        node.connect(m.gain).connect(this.audioCtx.destination);
      } catch {
        m.gain = null;
      }
    }
    this.media.set(c.id, m);
    return m;
  }

  private setGain(m: MediaEntry, g: number) {
    if (m.gain) {
      if (Math.abs(m.gain.gain.value - g) > 0.001) m.gain.gain.value = g;
      if (m.el.muted) m.el.muted = false;
    } else {
      const v = Math.min(1, g);
      if (Math.abs(m.el.volume - v) > 0.001) m.el.volume = v;
      m.el.muted = g <= 0;
    }
  }

  private release(id: string) {
    const m = this.media.get(id);
    if (!m) return;
    this.media.delete(id);
    if (!m.el.paused) m.el.pause();
    this.setGain(m, 0);
    this.idle.push(m);
    while (this.idle.length > MAX_IDLE) {
      const old = this.idle.shift()!;
      old.el.removeAttribute('src');
      old.el.load();
    }
  }

  private syncMedia(p: Project, t: number, playing: boolean) {
    const alive = new Set<string>();
    for (const c of p.clips) {
      if (c.type !== 'video' && c.type !== 'audio') continue;
      // видео нужно и за краями клипа, пока идёт переход
      const [from, end] = c.type === 'video' ? clipWindow(p, c) : [c.start, c.start + c.duration];
      if (t >= end || t < from - (playing ? PRELOAD_AHEAD : 0)) continue;
      const a = p.assets.find((x) => x.id === c.assetId);
      if (!a) continue;
      alive.add(c.id);
      let m = this.media.get(c.id);
      if (m && m.assetId !== a.id) {
        this.release(c.id);
        m = undefined;
      }
      if (!m) m = this.createMedia(c, a);
      const el = m.el;
      const active = t >= from;
      const srcT = Math.max(0, c.in + Math.max(from - c.start, t - c.start) * c.speed);
      // звук — только в собственных границах клипа: переход касается картинки
      const audible = t >= c.start && t < c.start + c.duration;
      this.setGain(m, audible && (a.hasAudio || c.type === 'audio') ? clipGain(p, c, t) : 0);

      if (playing && active) {
        if (el.playbackRate !== c.speed) el.playbackRate = c.speed;
        if (el.paused) {
          if (Math.abs(el.currentTime - srcT) > 0.04) el.currentTime = srcT;
          el.play().catch(() => {});
        } else if (!el.seeking && Math.abs(el.currentTime - srcT) > 0.25 * Math.max(1, c.speed)) {
          el.currentTime = srcT;
        }
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - srcT) > 0.4 / p.fps) {
          if (el.seeking) m.wantSeek = srcT;
          else {
            m.wantSeek = null;
            el.currentTime = srcT;
          }
        }
      }
    }
    for (const id of [...this.media.keys()]) if (!alive.has(id)) this.release(id);
  }

  private prune(p: Project) {
    const ids = new Set(p.clips.map((c) => c.id));
    for (const [id, e] of this.comp) {
      if (!ids.has(id)) {
        e.bitmap?.close();
        this.comp.delete(id);
      }
    }
    for (const [id, e] of this.fx) {
      if (!ids.has(id) || !p.clips.find((c) => c.id === id)?.effects?.length) {
        e.bitmap?.close();
        this.fx.delete(id);
      }
    }
    const assets = new Set(p.assets.map((a) => a.id));
    for (const id of [...this.images.keys()]) if (!assets.has(id)) this.images.delete(id);
  }
}

export const engine = new Engine();
