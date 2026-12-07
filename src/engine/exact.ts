// Покадрово-точный рендер: ждёт, пока каждое видео встанет ровно на нужный кадр.
// Используется для экспорта и для кадров, которые показываются ИИ.
import type { Asset, Clip, Project } from '../types';
import { clipBox, drawClip, drawFrame, type FrameSources } from './draw';
import { componentHost } from './sandbox';
import { clipWindow } from './transitions';
import { tx } from '../i18n';

function waitEvent(el: EventTarget, ok: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      el.removeEventListener(ok, onOk);
      el.removeEventListener('error', onErr);
      clearTimeout(timer);
      resolve(v);
    };
    const onOk = () => finish(true);
    const onErr = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    el.addEventListener(ok, onOk);
    el.addEventListener('error', onErr);
  });
}

/** Быстрая копия участка исходника с частыми ключевыми кадрами (готовит сервер перед экспортом) */
export interface SourcePiece { assetId: string; from: number; to: number; url: string }

export class ExactRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  private videos = new Map<string, HTMLVideoElement>();
  private images = new Map<string, HTMLImageElement>();
  private comps = new Map<string, ImageBitmap>();
  readonly errors: string[] = [];

  private sources: FrameSources = {
    video: (clip) => {
      const v = this.videos.get(clip.id);
      return v && v.readyState >= 2 && v.videoWidth > 0 ? v : null;
    },
    image: (a) => {
      const img = this.images.get(a.id);
      return img && img.complete && img.naturalWidth > 0 ? img : null;
    },
    component: (clip) => this.comps.get(clip.id) ?? null,
    layer: (clip) => this.layers.get(clip.id),
  };
  private layers = new Map<string, ImageBitmap>();
  private fxCanvas: OffscreenCanvas | null = null;

  private pieces: SourcePiece[];
  private offsets = new Map<string, number>();

  constructor(private p: Project, width: number, height: number, opts: { readback?: boolean; pieces?: SourcePiece[] } = {}) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d', { alpha: false, willReadFrequently: Boolean(opts.readback) })!;
    this.pieces = opts.pieces ?? [];
  }

  private async prepVideo(c: Clip, a: Asset, srcT: number): Promise<void> {
    let v = this.videos.get(c.id);
    if (!v) {
      // если для этого участка исходника подготовлена быстрая копия — берём её
      const piece = this.pieces.find((x) => x.assetId === a.id && c.in >= x.from - 0.001 && c.in + c.duration * c.speed <= x.to + 0.001);
      this.offsets.set(c.id, piece ? piece.from : 0);
      v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.playsInline = true;
      v.src = piece ? piece.url : a.url;
      this.videos.set(c.id, v);
      if (v.readyState < 2) {
        const ok = await waitEvent(v, 'loadeddata', 15000);
        if (!ok) this.errors.push(tx('не удалось открыть видео «{0}»', a.name));
      }
    }
    srcT -= this.offsets.get(c.id) ?? 0;
    // небольшой сдвиг внутрь кадра, чтобы из-за округления не попасть на предыдущий
    const eps = a.fps > 0 ? 0.25 / a.fps : 0.004;
    const max = Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.002) : srcT + eps;
    const target = Math.min(Math.max(0, srcT + eps), max);
    if (!v.seeking && Math.abs(v.currentTime - target) < 1e-4) return;
    const seeked = waitEvent(v, 'seeked', 8000);
    v.currentTime = target;
    await seeked;
  }

  private async prepImage(a: Asset): Promise<void> {
    if (this.images.has(a.id)) return;
    const img = new Image();
    img.src = a.url;
    this.images.set(a.id, img);
    try {
      await img.decode();
    } catch {
      this.errors.push(tx('не удалось открыть картинку «{0}»', a.name));
    }
  }

  private async prepComponent(c: Clip, lt: number, scale: number): Promise<void> {
    const def = c.component;
    if (!def) return;
    try {
      const bmp = await componentHost.render({
        code: def.code, t: lt, dur: c.in + c.duration, params: def.values, W: this.p.width, H: this.p.height, scale,
      });
      this.comps.get(c.id)?.close();
      this.comps.set(c.id, bmp);
    } catch (e) {
      this.comps.get(c.id)?.close();
      this.comps.delete(c.id);
      const msg = tx('элемент «{0}» ({1}): {2}', def.name, c.id, (e as Error).message);
      if (!this.errors.includes(msg)) this.errors.push(msg);
    }
  }

  /** Нарисовать кадр момента t на this.canvas */
  async render(t: number): Promise<void> {
    const p = this.p;
    const scale = this.canvas.width / p.width;
    const hidden = new Set(p.tracks.filter((x) => x.hidden || x.kind !== 'video').map((x) => x.id));
    const jobs: Promise<void>[] = [];
    for (const c of p.clips) {
      const [from, end] = clipWindow(p, c);
      if (t >= end) {
        // клип позади — освобождаем декодер
        const v = this.videos.get(c.id);
        if (v) {
          v.removeAttribute('src');
          v.load();
          this.videos.delete(c.id);
        }
        const b = this.comps.get(c.id);
        if (b) {
          b.close();
          this.comps.delete(c.id);
        }
        continue;
      }
      if (t < from || hidden.has(c.trackId)) continue;
      if (c.type === 'video' || c.type === 'image') {
        const a = p.assets.find((x) => x.id === c.assetId);
        if (!a) continue;
        jobs.push(c.type === 'video' ? this.prepVideo(c, a, c.in + (t - c.start) * c.speed) : this.prepImage(a));
      } else if (c.type === 'component') {
        jobs.push(this.prepComponent(c, c.in + Math.min(Math.max(0, t - c.start), c.duration), Math.min(1, scale)));
      }
    }
    await Promise.all(jobs);

    // клипы с эффектами: рисуем чистый слой и пропускаем через песочницу
    for (const [id, bmp] of this.layers) {
      bmp.close();
      this.layers.delete(id);
    }
    for (const c of p.clips) {
      const win = clipWindow(p, c);
      if (!c.effects?.length || t < win[0] || t >= win[1] || hidden.has(c.trackId)) continue;
      const k = Math.min(1, scale);
      const w = Math.max(2, Math.round(p.width * k)), h = Math.max(2, Math.round(p.height * k));
      if (!this.fxCanvas || this.fxCanvas.width !== w || this.fxCanvas.height !== h) this.fxCanvas = new OffscreenCanvas(w, h);
      const lctx = this.fxCanvas.getContext('2d')!;
      lctx.setTransform(w / p.width, 0, 0, h / p.height, 0, 0);
      lctx.clearRect(0, 0, p.width, p.height);
      if (!drawClip(lctx, p, c, t, clipBox(p, c, t), this.sources, { pxScale: k }, true)) continue;
      try {
        this.layers.set(
          c.id,
          await componentHost.effect({
            chain: c.effects.map((f) => ({ code: f.code, params: f.values })),
            bitmap: this.fxCanvas.transferToImageBitmap(),
            t: c.in + (t - c.start),
            dur: c.in + c.duration,
            W: p.width,
            H: p.height,
            scale: k,
          }),
        );
      } catch (e) {
        const msg = tx('эффект на клипе {0}: {1}', c.id, (e as Error).message);
        if (!this.errors.includes(msg)) this.errors.push(msg);
      }
    }

    this.ctx.setTransform(this.canvas.width / p.width, 0, 0, this.canvas.height / p.height, 0, 0);
    drawFrame(this.ctx, p, t, this.sources, { pxScale: scale });
  }

  dispose() {
    for (const v of this.videos.values()) {
      v.removeAttribute('src');
      v.load();
    }
    this.videos.clear();
    for (const b of this.comps.values()) b.close();
    this.comps.clear();
    for (const b of this.layers.values()) b.close();
    this.layers.clear();
    this.images.clear();
  }
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality = 0.8): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) return reject(new Error(tx('не удалось закодировать кадр')));
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1]);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      },
      'image/jpeg',
      quality,
    );
  });
}

/** Контактный лист из кадров таймлайна — чтобы ИИ посмотрел на результат одной картинкой */
export async function captureFrames(p: Project, times: number[], maxSide = 640): Promise<{ jpegBase64: string; errors: string[]; cols: number; rows: number }> {
  const n = Math.max(1, Math.min(times.length, 12));
  const list = times.slice(0, n);
  const k = Math.min(1, (n === 1 ? maxSide : Math.max(240, maxSide / 2)) / Math.max(p.width, p.height));
  const w = Math.max(2, Math.round(p.width * k)), h = Math.max(2, Math.round(p.height * k));
  const r = new ExactRenderer(p, w, h);
  try {
    if (n === 1) {
      await r.render(list[0]);
      return { jpegBase64: await canvasToJpeg(r.canvas), errors: r.errors, cols: 1, rows: 1 };
    }
    const cols = Math.min(n, p.width >= p.height ? 3 : 4);
    const rows = Math.ceil(n / cols);
    const gap = 6, label = 22;
    const sheet = document.createElement('canvas');
    sheet.width = cols * w + (cols + 1) * gap;
    sheet.height = rows * (h + label) + (rows + 1) * gap;
    const sctx = sheet.getContext('2d')!;
    sctx.fillStyle = '#111';
    sctx.fillRect(0, 0, sheet.width, sheet.height);
    sctx.font = '600 15px "Segoe UI", sans-serif';
    sctx.textBaseline = 'middle';
    for (let i = 0; i < n; i++) {
      await r.render(list[i]);
      const x = gap + (i % cols) * (w + gap);
      const y = gap + Math.floor(i / cols) * (h + label + gap);
      sctx.drawImage(r.canvas, x, y + label);
      sctx.fillStyle = '#fff';
      sctx.fillText(tx('{0} с', list[i].toFixed(2)), x + 4, y + label / 2);
    }
    return { jpegBase64: await canvasToJpeg(sheet), errors: r.errors, cols, rows };
  } finally {
    r.dispose();
  }
}

/** Пробный прогон элементов: ловим ошибки в коде, пока ИИ ещё может их исправить */
export async function checkComponents(p: Project, clipIds: string[]): Promise<string[]> {
  const errors: string[] = [];
  for (const id of clipIds) {
    const c = p.clips.find((x) => x.id === id);
    if (!c?.component) continue;
    for (const f of [0, 0.5, 0.98]) {
      try {
        const bmp = await componentHost.render({
          code: c.component.code, t: c.in + c.duration * f, dur: c.in + c.duration, params: c.component.values,
          W: p.width, H: p.height, scale: Math.min(1, 320 / Math.max(p.width, p.height)),
        });
        bmp.close();
      } catch (e) {
        errors.push(tx('элемент «{0}» ({1}) падает на t={2} с: {3}', c.component.name, id, (c.duration * f).toFixed(2), (e as Error).message));
        break;
      }
    }
  }
  return errors;
}

/** Пробный прогон эффектов на пустой картинке: ловим ошибки в коде */
export async function checkEffects(p: Project, clipIds: string[]): Promise<string[]> {
  const errors: string[] = [];
  const k = Math.min(1, 320 / Math.max(p.width, p.height));
  for (const id of clipIds) {
    const c = p.clips.find((x) => x.id === id);
    if (!c?.effects?.length) continue;
    for (const f of [0, 0.5]) {
      try {
        const blank = new OffscreenCanvas(Math.max(2, Math.round(p.width * k)), Math.max(2, Math.round(p.height * k)));
        const bctx = blank.getContext('2d')!;
        bctx.fillStyle = '#808080';
        bctx.fillRect(0, 0, blank.width, blank.height);
        const out = await componentHost.effect({
          chain: c.effects.map((e) => ({ code: e.code, params: e.values })),
          bitmap: blank.transferToImageBitmap(),
          t: c.in + c.duration * f,
          dur: c.in + c.duration,
          W: p.width,
          H: p.height,
          scale: k,
        });
        out.close();
      } catch (e) {
        errors.push(tx('эффект на клипе {0} падает: {1}', id, (e as Error).message));
        break;
      }
    }
  }
  return errors;
}
