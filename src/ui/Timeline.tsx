import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines, Eye, EyeOff, Film, Image as ImageIcon, Lock, LockOpen, Magnet, MousePointer2, Plus, Redo2, ScanEye, Scissors,
  Sparkles, SquareSplitHorizontal, Trash2, Type, Undo2, Volume2, VolumeX, X, ZoomIn, ZoomOut, Maximize2, Blend,
} from 'lucide-react';
import { getState, useStore } from '../state/store';
import {
  EPS, addTrack, clipEnd, hasMedia, isFree, projectDuration, removeTrack, snapFrame, splitClip, trackKindFor, trimStart,
} from '../state/ops';
import { addAssetToTimeline, deleteSelection, importFiles, splitAtPlayhead, useLibraryItem } from '../actions';
import { engine } from '../engine/engine';
import { IconButton, formatTime, trackPointer, winOf } from './kit';
import { PopOutButton } from './Dock';
import { setSkim, setSnap } from '../prefs';
import type { Asset, Clip, Project, Track } from '../types';
import { td, tx } from '../i18n';

const HEAD_W = 136;
const RULER_H = 26;
const ROW_H = { video: 58, audio: 46 } as const;
const MIN_ZOOM = 4, MAX_ZOOM = 600;

function nearestFreeStart(p: Project, trackId: string, desired: number, duration: number, ignore: Set<string>): number {
  const others = p.clips.filter((c) => c.trackId === trackId && !ignore.has(c.id)).sort((a, b) => a.start - b.start);
  let best: number | null = null;
  let prevEnd = 0;
  for (const o of [...others, null]) {
    const gapEnd = o ? o.start : Infinity;
    if (gapEnd - prevEnd >= duration - EPS) {
      const s = Math.min(Math.max(desired, prevEnd), gapEnd - duration);
      if (best === null || Math.abs(s - desired) < Math.abs(best - desired)) best = s;
    }
    if (o) prevEnd = Math.max(prevEnd, clipEnd(o));
  }
  return Math.max(0, best ?? prevEnd);
}

// ---------- содержимое клипа ----------

function Filmstrip({ clip, asset, zoom, height }: { clip: Clip; asset: Asset; zoom: number; height: number }) {
  const strip = asset.strip!;
  const natural = Math.max(8, Math.round((height * strip.w) / strip.h));
  const w = clip.duration * zoom;
  const n = Math.min(40, Math.max(1, Math.ceil(w / natural)));
  const tw = n === 40 ? w / n : natural;
  const tiles = [];
  for (let i = 0; i < n; i++) {
    const srcT = clip.in + (((i + 0.5) * tw) / zoom) * clip.speed;
    const idx = Math.min(strip.count - 1, Math.max(0, Math.floor(srcT / strip.interval)));
    tiles.push(
      <i key={i} style={{ left: i * tw, width: tw + 0.5, backgroundImage: `url(${strip.url})`, backgroundSize: `${strip.count * tw}px 100%`, backgroundPosition: `${-idx * tw}px 0` }} />,
    );
  }
  return <div className="clip-strip">{tiles}</div>;
}

const peaksCache = new Map<string, Promise<{ rate: number; peaks: number[] } | null>>();
function loadPeaks(url: string) {
  let p = peaksCache.get(url);
  if (!p) {
    p = fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    peaksCache.set(url, p);
  }
  return p;
}

function Waveform({ clip, asset, zoom, height }: { clip: Clip; asset: Asset; zoom: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = Math.max(2, Math.min(2400, Math.round(clip.duration * zoom)));
  useEffect(() => {
    let alive = true;
    void loadPeaks(asset.peaks!).then((data) => {
      const canvas = ref.current;
      if (!alive || !canvas || !data) return;
      canvas.width = w;
      canvas.height = height;
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, w, height);
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      const mid = height / 2;
      for (let x = 0; x < w; x++) {
        const a = Math.floor((clip.in + (x / w) * clip.duration * clip.speed) * data.rate);
        const b = Math.max(a + 1, Math.floor((clip.in + ((x + 1) / w) * clip.duration * clip.speed) * data.rate));
        let peak = 0;
        for (let i = a; i < b && i < data.peaks.length; i++) if (data.peaks[i] > peak) peak = data.peaks[i];
        const h = Math.max(1, (peak / 255) * (height - 6) * Math.min(1.5, Math.max(0.15, clip.volume)));
        ctx.fillRect(x, mid - h / 2, 1, h);
      }
    });
    return () => {
      alive = false;
    };
  }, [asset.peaks, clip.in, clip.duration, clip.speed, clip.volume, w, height]);
  return <canvas ref={ref} className="clip-wave" />;
}

const TYPE_ICON = { video: Film, image: ImageIcon, audio: AudioLines, text: Type, component: Sparkles } as const;

interface ClipViewProps {
  clip: Clip;
  asset?: Asset;
  zoom: number;
  height: number;
  selected: boolean;
  error?: string;
  onDown: (e: React.PointerEvent, clip: Clip) => void;
  onTrim: (e: React.PointerEvent, clip: Clip, edge: 'l' | 'r') => void;
}

const ClipView = memo(function ClipView({ clip, asset, zoom, height, selected, error, onDown, onTrim }: ClipViewProps) {
  const Icon = TYPE_ICON[clip.type];
  const label = clip.type === 'text' ? clip.text?.content.replace(/\n/g, ' ') : clip.type === 'component' ? td(clip.component?.name) : clip.name ?? asset?.name;
  const inner = height - 8;
  const hasKf = Object.keys(clip.keyframes).length > 0;
  return (
    <div
      className={`clip ${clip.type}${selected ? ' selected' : ''}${error ? ' broken' : ''}`}
      style={{ left: clip.start * zoom, width: Math.max(2, clip.duration * zoom) }}
      onPointerDown={(e) => onDown(e, clip)}
      title={error ? tx('Ошибка в коде элемента: {0}', error) : label}
      data-clip={clip.id}
    >
      {clip.type === 'video' && asset?.strip && <Filmstrip clip={clip} asset={asset} zoom={zoom} height={inner} />}
      {clip.type === 'image' && asset?.thumb && <div className="clip-image" style={{ backgroundImage: `url(${asset.thumb})` }} />}
      {clip.type === 'audio' && asset?.peaks && <Waveform clip={clip} asset={asset} zoom={zoom} height={inner} />}
      <span className="clip-label">
        <Icon size={12} />
        <span>{label}</span>
        {clip.speed !== 1 && <b>{Math.round(clip.speed * 100) / 100}×</b>}
        {hasKf && <b title={tx('Есть анимация по ключам')}>◆</b>}
        {clip.muted && hasMedia(clip) && <VolumeX size={11} />}
        {error && <b className="warn">!</b>}
      </span>
      {clip.transition && (
        <span className="clip-transition" style={{ width: Math.max(16, (clip.transition.duration / 2) * zoom) }} title={tx('Переход: {0}, {1} с', clip.transition.type, clip.transition.duration)}>
          <Blend size={11} />
        </span>
      )}
      <span className="clip-handle l" onPointerDown={(e) => onTrim(e, clip, 'l')} />
      <span className="clip-handle r" onPointerDown={(e) => onTrim(e, clip, 'r')} />
    </div>
  );
});

// ---------- линейка и плейхед ----------

const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];

function Ruler({ zoom, left, width, total }: { zoom: number; left: number; width: number; total: number }) {
  const step = STEPS.find((s) => s * zoom >= 72) ?? 3600;
  const minor = step / 5;
  const from = Math.max(0, Math.floor((left - 40) / zoom / minor) * minor);
  const to = Math.min(total / zoom, (left + width + 40) / zoom);
  const ticks = [];
  for (let i = Math.round(from / minor); i * minor <= to; i++) {
    const t = i * minor;
    const major = i % 5 === 0;
    const mm = Math.floor(t / 60), ss = t - mm * 60;
    ticks.push(
      <span key={i} className={`tick${major ? ' major' : ''}`} style={{ left: t * zoom }}>
        {major && <em>{step < 1 ? `${mm}:${ss.toFixed(1).padStart(4, '0')}` : `${mm}:${String(Math.round(ss)).padStart(2, '0')}`}</em>}
      </span>,
    );
  }
  return <>{ticks}</>;
}

/** Линия плейхеда поверх дорожек. scrollLeft — насколько таймлайн прокручен вправо. */
function Playhead({ scroller, scrollLeft }: { scroller: React.RefObject<HTMLDivElement | null>; scrollLeft: number }) {
  const time = useStore((s) => s.time);
  const zoom = useStore((s) => s.zoom);
  const playing = useStore((s) => s.playing);
  const x = HEAD_W + time * zoom;
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    if (x > el.scrollLeft + el.clientWidth - 48 || x < el.scrollLeft + HEAD_W) el.scrollLeft = Math.max(0, x - HEAD_W - 60);
  }, [x, playing, scroller]);
  // плейхед ушёл левее видимой части — прячем, иначе он рисуется поверх колонки с названиями дорожек
  if (time * zoom < scrollLeft - 0.5) return null;
  return <div className="playhead" style={{ transform: `translateX(${x}px)` }} />;
}

/** Метки на линейке (например, доли ритма): клик — перейти, правый клик — убрать */
function MarkerFlags({ zoom, left, width }: { zoom: number; left: number; width: number }) {
  const markers = useStore((s) => s.project.markers);
  const from = (left - 20) / zoom, to = (left + width + 20) / zoom;
  return (
    <>
      {markers.filter((m) => m.t >= from && m.t <= to).map((m) => (
        <span
          key={m.id}
          className="marker"
          style={{ left: m.t * zoom }}
          title={tx('Метка{0} — правый клик убирает', m.label ? ` «${m.label}»` : '')}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            engine.pause();
            engine.seek(m.t);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            getState().commit((d) => void (d.markers = d.markers.filter((x) => x.id !== m.id)));
          }}
        />
      ))}
    </>
  );
}

/** Тонкие линии меток поверх дорожек */
function MarkerLines({ zoom, left, width }: { zoom: number; left: number; width: number }) {
  const markers = useStore((s) => s.project.markers);
  const from = (left - 20) / zoom, to = (left + width + 20) / zoom;
  return (
    <>
      {markers.filter((m) => m.t >= from && m.t <= to && m.t * zoom >= left - 0.5).map((m) => (
        <i key={m.id} className="marker-line" style={{ left: HEAD_W + m.t * zoom }} />
      ))}
    </>
  );
}

/** Призрачная линия под указателем мыши: показывает, какой момент сейчас в превью */
function HoverLine({ scrollLeft }: { scrollLeft: number }) {
  const hover = useStore((s) => (s.playing ? null : s.hoverTime));
  const zoom = useStore((s) => s.zoom);
  if (hover === null || hover * zoom < scrollLeft - 0.5) return null;
  return <div className="hover-line" style={{ transform: `translateX(${HEAD_W + hover * zoom}px)` }} />;
}

/** Подпись времени под указателем — в линейке */
function HoverCap() {
  const hover = useStore((s) => (s.playing ? null : s.hoverTime));
  const zoom = useStore((s) => s.zoom);
  const fps = useStore((s) => s.project.fps);
  if (hover === null) return null;
  return <span className="hover-cap" style={{ transform: `translateX(${hover * zoom}px)` }}>{formatTime(hover, fps)}</span>;
}

/** Бегунок плейхеда в линейке: линейка сама обрезает его у края колонки дорожек */
function PlayheadCap() {
  const time = useStore((s) => s.time);
  const zoom = useStore((s) => s.zoom);
  return <span className="playhead-cap" style={{ transform: `translateX(${time * zoom}px)` }} />;
}

// ---------- сам таймлайн ----------

export function Timeline() {
  const project = useStore((s) => s.project);
  const zoom = useStore((s) => s.zoom);
  const selection = useStore((s) => s.selection);
  const tool = useStore((s) => s.tool);
  const snap = useStore((s) => s.snap);
  const skim = useStore((s) => s.skim);
  const errors = useStore((s) => s.componentErrors);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ left: 0, width: 1200 });

  const duration = projectDuration(project);
  // плейхед можно увести за конец ролика — таймлайн удлиняется вслед за ним (с шагом в секунду, чтобы не перерисовываться на каждый кадр)
  const beyond = useStore((s) => Math.max(0, Math.ceil(s.time - projectDuration(s.project))));
  const contentW = Math.max(view.width - HEAD_W, (duration + beyond + 6) * zoom + 240);
  const selected = useMemo(() => new Set(selection), [selection]);
  const assets = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets]);
  const byTrack = useMemo(() => {
    const m = new Map<string, Clip[]>();
    for (const c of project.clips) {
      const list = m.get(c.trackId);
      if (list) list.push(c);
      else m.set(c.trackId, [c]);
    }
    return m;
  }, [project.clips]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const win = winOf(el);
    let raf = 0;
    const update = () => {
      win.cancelAnimationFrame(raf);
      raf = win.requestAnimationFrame(() => setView({ left: el.scrollLeft, width: el.clientWidth }));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new (win as Window & typeof globalThis).ResizeObserver(update);
    ro.observe(el);
    return () => {
      win.cancelAnimationFrame(raf);
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, []);

  const timeAt = useCallback((clientX: number) => {
    const el = scroller.current!;
    return Math.max(0, (clientX - el.getBoundingClientRect().left + el.scrollLeft - HEAD_W) / getState().zoom);
  }, []);

  const trackAt = useCallback((clientY: number): Track | null => {
    const el = scroller.current!;
    let y = clientY - el.getBoundingClientRect().top + el.scrollTop - RULER_H;
    for (const t of getState().project.tracks) {
      const h = ROW_H[t.kind];
      if (y >= 0 && y < h) return t;
      y -= h;
    }
    return null;
  }, []);

  const setZoom = useCallback((next: number, anchorClientX?: number) => {
    const el = scroller.current;
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    if (!el) return useStore.setState({ zoom: z });
    const rect = el.getBoundingClientRect();
    // без явной точки масштабируем вокруг плейхеда, если он на экране, иначе вокруг середины
    const playheadX = rect.left + HEAD_W + getState().time * getState().zoom - el.scrollLeft;
    const centerX = playheadX > rect.left + HEAD_W && playheadX < rect.right ? playheadX : rect.left + HEAD_W + (el.clientWidth - HEAD_W) / 2;
    const ax = anchorClientX === undefined ? centerX : anchorClientX;
    const t = (ax - rect.left + el.scrollLeft - HEAD_W) / getState().zoom;
    useStore.setState({ zoom: z });
    winOf(el).requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, t * z + HEAD_W - (ax - rect.left));
    });
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setZoom(getState().zoom * (e.deltaY < 0 ? 1.18 : 1 / 1.18), e.clientX);
        return;
      }
      // обычное колесо листает таймлайн вбок, если дорожки и так помещаются по высоте
      if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollHeight <= el.clientHeight + 1) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [setZoom]);

  /** Перетаскивание с автопрокруткой: когда указатель у края, таймлайн сам едет дальше */
  const dragScroll = useCallback((e: { target: EventTarget | null }, onMove: (ev: PointerEvent) => void, onUp?: () => void) => {
    const el = scroller.current!;
    const win = winOf(el);
    let last: PointerEvent | null = null;
    let raf = 0;
    let prev = performance.now();
    const tick = () => {
      raf = win.requestAnimationFrame(tick);
      const now = performance.now();
      const dt = Math.min(0.1, (now - prev) / 1000);
      prev = now;
      if (!last) return;
      const rect = el.getBoundingClientRect();
      const zone = 36;
      const overRight = last.clientX - (rect.right - zone);
      const overLeft = rect.left + HEAD_W + zone - last.clientX;
      // чем глубже указатель в краевой зоне (и за ней), тем быстрее едет таймлайн
      let speed = 0;
      if (overRight > 0) speed = Math.min(1800, 240 + overRight * 22);
      else if (overLeft > 0 && el.scrollLeft > 0) speed = -Math.min(1800, 240 + overLeft * 22);
      if (!speed) return;
      const before = el.scrollLeft;
      el.scrollLeft = before + speed * dt;
      if (el.scrollLeft !== before) onMove(last);
    };
    raf = win.requestAnimationFrame(tick);
    trackPointer(
      e,
      (ev) => {
        last = ev;
        onMove(ev);
      },
      () => {
        win.cancelAnimationFrame(raf);
        onUp?.();
      },
    );
  }, []);

  /** Просмотр по наведению: превью показывает кадр под указателем, плейхед остаётся на месте */
  const onHover = (e: React.PointerEvent) => {
    const st = getState();
    const el = scroller.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const inside = e.clientX >= rect.left + HEAD_W && e.clientY >= rect.top && e.clientY <= rect.bottom;
    if (!st.skim || st.playing || e.buttons !== 0 || !inside) {
      if (st.hoverTime !== null) useStore.setState({ hoverTime: null });
      return;
    }
    const t = snapFrame(st.project, timeAt(e.clientX));
    const next = t <= projectDuration(st.project) ? t : null;
    if (next !== st.hoverTime) useStore.setState({ hoverTime: next });
  };
  const clearHover = () => {
    if (getState().hoverTime !== null) useStore.setState({ hoverTime: null });
  };

  const fitZoom = () => {
    const el = scroller.current;
    if (!el || duration <= 0) return;
    useStore.setState({ zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (el.clientWidth - HEAD_W - 40) / duration)) });
    el.scrollLeft = 0;
  };
  // «Вид → Весь проект на таймлайне» и Shift+Z
  const fitRef = useRef(fitZoom);
  fitRef.current = fitZoom;
  useEffect(() => {
    const on = () => fitRef.current();
    window.addEventListener('rikiddo:fit-timeline', on);
    return () => window.removeEventListener('rikiddo:fit-timeline', on);
  }, []);

  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    engine.pause();
    const go = (x: number) => engine.seek(snapFrame(getState().project, timeAt(x)));
    go(e.clientX);
    dragScroll(e, (ev) => go(ev.clientX));
  };

  const onClipDown = useCallback((e: React.PointerEvent, clip: Clip) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const st = getState();
    const base = st.project;
    const locked = (id: string) => base.tracks.find((t) => t.id === id)?.locked;
    if (st.tool === 'razor') {
      if (locked(clip.trackId)) return;
      try {
        st.commit((d) => void splitClip(d, clip.id, timeAt(e.clientX)));
      } catch {
        /* клик по самому краю клипа */
      }
      return;
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      st.select([clip.id], true);
      return;
    }
    let sel = st.selection;
    if (!sel.includes(clip.id)) {
      sel = [clip.id];
      st.select(sel);
    }
    if (locked(clip.trackId)) return;
    const moving = base.clips.filter((c) => sel.includes(c.id) && !locked(c.trackId));
    const ids = new Set(moving.map((c) => c.id));
    const starts = new Map(moving.map((c) => [c.id, c.start]));
    const minStart = Math.min(...moving.map((c) => c.start));
    const snapPoints = [0, st.time, ...base.markers.map((m) => m.t), ...base.clips.filter((c) => !ids.has(c.id)).flatMap((c) => [c.start, clipEnd(c)])];
    const x0 = e.clientX, y0 = e.clientY;
    const scroll0 = scroller.current?.scrollLeft ?? 0;
    const scrolled = () => (scroller.current?.scrollLeft ?? scroll0) - scroll0;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0 + scrolled()) < 3 && Math.abs(ev.clientY - y0) < 3) return;
      if (!moved) {
        moved = true;
        st.gestureStart();
      }
      const z = getState().zoom;
      let dt = Math.max(-minStart, (ev.clientX - x0 + scrolled()) / z);
      if (getState().snap && !ev.altKey) {
        let best = 8 / z, adj = 0;
        for (const c of moving) {
          const s = starts.get(c.id)! + dt;
          for (const edge of [s, s + c.duration]) {
            for (const sp of snapPoints) {
              if (Math.abs(sp - edge) < best) {
                best = Math.abs(sp - edge);
                adj = sp - edge;
              }
            }
          }
        }
        dt = Math.max(-minStart, dt + adj);
      }
      let target = clip.trackId;
      if (moving.length === 1) {
        const row = trackAt(ev.clientY);
        if (row && row.kind === trackKindFor(clip.type) && !row.locked) target = row.id;
      }
      st.gestureUpdate((d) => {
        if (moving.length === 1) {
          const c = d.clips.find((x) => x.id === clip.id);
          if (!c) return;
          c.trackId = target;
          c.start = snapFrame(d, nearestFreeStart(d, target, starts.get(c.id)! + dt, c.duration, ids));
        } else if (moving.every((m) => isFree(d, m.trackId, starts.get(m.id)! + dt, starts.get(m.id)! + dt + m.duration, ids))) {
          for (const m of moving) {
            const c = d.clips.find((x) => x.id === m.id);
            if (c) c.start = snapFrame(d, starts.get(m.id)! + dt);
          }
        }
      });
    };
    dragScroll(e, move, () => {
      if (moved) getState().gestureEnd();
    });
  }, [timeAt, trackAt, dragScroll]);

  const onTrim = useCallback((e: React.PointerEvent, clip: Clip, edge: 'l' | 'r') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const st = getState();
    const base = st.project;
    if (st.tool === 'razor' || base.tracks.find((t) => t.id === clip.trackId)?.locked) return;
    st.select([clip.id]);
    const asset = base.assets.find((a) => a.id === clip.assetId);
    const others = base.clips.filter((c) => c.trackId === clip.trackId && c.id !== clip.id);
    const prevEnd = Math.max(0, ...others.filter((c) => clipEnd(c) <= clip.start + EPS).map(clipEnd));
    const nextStart = Math.min(Infinity, ...others.filter((c) => c.start >= clipEnd(clip) - EPS).map((c) => c.start));
    const media = hasMedia(clip);
    const minStart = Math.max(prevEnd, media ? clip.start - clip.in / clip.speed : 0);
    const maxEnd = Math.min(nextStart, media && asset?.duration ? clip.start + (asset.duration - clip.in) / clip.speed : Infinity);
    const frame = 1 / base.fps;
    const snapPoints = [st.time, ...base.markers.map((m) => m.t), ...base.clips.filter((c) => c.id !== clip.id).flatMap((c) => [c.start, clipEnd(c)])];
    const x0 = e.clientX;
    const scroll0 = scroller.current?.scrollLeft ?? 0;
    const scrolled = () => (scroller.current?.scrollLeft ?? scroll0) - scroll0;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0 + scrolled()) < 2) return;
      if (!moved) {
        moved = true;
        st.gestureStart();
      }
      const z = getState().zoom;
      let edgeTime = (edge === 'l' ? clip.start : clipEnd(clip)) + (ev.clientX - x0 + scrolled()) / z;
      if (getState().snap && !ev.altKey) {
        const near = snapPoints.find((sp) => Math.abs(sp - edgeTime) < 8 / z);
        if (near !== undefined) edgeTime = near;
      }
      st.gestureUpdate((d) => {
        const c = d.clips.find((x) => x.id === clip.id);
        if (!c) return;
        Object.assign(c, JSON.parse(JSON.stringify(clip)) as Clip);
        if (edge === 'l') trimStart(d, c, snapFrame(d, Math.min(Math.max(edgeTime, minStart), clipEnd(clip) - frame)));
        else c.duration = Math.max(frame, snapFrame(d, Math.min(Math.max(edgeTime, clip.start + frame), maxEnd)) - c.start);
      });
    };
    dragScroll(e, move, () => {
      if (moved) getState().gestureEnd();
    });
  }, []);

  const onLaneDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.clip')) return;
    getState().select([]);
    scrub(e);
  };

  const onDrop = (e: React.DragEvent, track: Track) => {
    e.preventDefault();
    const t = snapFrame(getState().project, timeAt(e.clientX));
    const assetId = e.dataTransfer.getData('application/x-rikiddo-asset');
    const libId = e.dataTransfer.getData('application/x-rikiddo-lib');
    if (assetId) addAssetToTimeline(assetId, { start: t, trackId: track.id });
    else if (libId) {
      const item = getState().library.find((x) => x.id === libId);
      if (item) {
        engine.seek(t);
        useLibraryItem(item);
      }
    } else if (e.dataTransfer.files.length) {
      void importFiles([...e.dataTransfer.files]).then((list) => list.forEach((a, i) => addAssetToTimeline(a.id, i === 0 ? { start: t, trackId: track.id } : {})));
    }
  };

  const patchTrack = (id: string, patch: Partial<Track>) =>
    getState().commit((d) => {
      const t = d.tracks.find((x) => x.id === id);
      if (t) Object.assign(t, patch);
    });

  const dropTrack = (t: Track) => {
    const n = project.clips.filter((c) => c.trackId === t.id).length;
    if (n && !window.confirm(tx('Удалить дорожку {0} вместе с клипами ({1})?', t.name, n))) return;
    try {
      getState().commit((d) => removeTrack(d, t.id));
    } catch (err) {
      getState().toast((err as Error).message, 'error');
    }
  };

  return (
    <div className={`timeline tool-${tool}`}>
      <div className="tl-toolbar">
        <div className="tl-group">
          <IconButton title={tx('Выделение (V)')} active={tool === 'select'} onClick={() => useStore.setState({ tool: 'select' })}><MousePointer2 size={16} /></IconButton>
          <IconButton title={tx('Лезвие: клик по клипу режет его (C)')} active={tool === 'razor'} onClick={() => useStore.setState({ tool: 'razor' })}><Scissors size={16} /></IconButton>
        </div>
        <div className="tl-group">
          <IconButton title={tx('Разрезать по плейхеду (S)')} onClick={splitAtPlayhead}><SquareSplitHorizontal size={16} /></IconButton>
          <IconButton title={tx('Удалить выделенное (Delete; с Shift — сомкнуть)')} disabled={!selection.length} onClick={() => deleteSelection(false)}><Trash2 size={16} /></IconButton>
        </div>
        <div className="tl-group">
          <IconButton title={tx('Отменить (Ctrl+Z)')} disabled={!canUndo} onClick={() => getState().undo()}><Undo2 size={16} /></IconButton>
          <IconButton title={tx('Вернуть (Ctrl+Shift+Z)')} disabled={!canRedo} onClick={() => getState().redo()}><Redo2 size={16} /></IconButton>
        </div>
        <div className="tl-group">
          <IconButton title={tx('Прилипание к краям клипов и плейхеду')} active={snap} onClick={() => setSnap(!snap)}><Magnet size={16} /></IconButton>
          <IconButton
            title={tx('Просмотр по наведению: превью показывает кадр под указателем мыши')}
            active={skim}
            onClick={() => setSkim(!skim)}
          >
            <ScanEye size={16} />
          </IconButton>
        </div>
        <div className="tl-group">
          <button type="button" className="chip-btn" onClick={() => getState().commit((d) => void addTrack(d, 'video'))}><Plus size={13} /> {tx('Видеодорожка')}</button>
          <button type="button" className="chip-btn" onClick={() => getState().commit((d) => void addTrack(d, 'audio'))}><Plus size={13} /> {tx('Аудиодорожка')}</button>
        </div>
        <div className="tl-spacer" />
        <div className="tl-group">
          <IconButton title={tx('Мельче (Ctrl+колесо)')} onClick={() => setZoom(zoom / 1.4)}><ZoomOut size={16} /></IconButton>
          <input className="zoom-range" type="range" min={Math.log(MIN_ZOOM)} max={Math.log(MAX_ZOOM)} step={0.01} value={Math.log(zoom)} onChange={(e) => setZoom(Math.exp(Number(e.target.value)))} aria-label={tx('Масштаб таймлайна')} />
          <IconButton title={tx('Крупнее (Ctrl+колесо)')} onClick={() => setZoom(zoom * 1.4)}><ZoomIn size={16} /></IconButton>
          <IconButton title={tx('Весь проект на таймлайне (Shift+Z)')} onClick={fitZoom}><Maximize2 size={15} /></IconButton>
          <PopOutButton id="timeline" />
        </div>
      </div>

      <div className="tl-scroll" ref={scroller} onPointerMove={onHover} onPointerLeave={clearHover}>
        <div className="tl-content" style={{ width: HEAD_W + contentW }}>
          <div className="tl-ruler-row" style={{ height: RULER_H }}>
            <div className="tl-corner" style={{ width: HEAD_W }} />
            <div className="tl-ruler" style={{ width: contentW }} onPointerDown={scrub}>
              <Ruler zoom={zoom} left={Math.max(0, view.left - HEAD_W)} width={view.width} total={contentW} />
              <MarkerFlags zoom={zoom} left={Math.max(0, view.left - HEAD_W)} width={view.width} />
              <HoverCap />
              <PlayheadCap />
            </div>
          </div>
          {project.tracks.map((track) => {
            const h = ROW_H[track.kind];
            return (
              <div key={track.id} className={`tl-row ${track.kind}${track.locked ? ' locked' : ''}${track.hidden ? ' hidden' : ''}`} style={{ height: h }}>
                <div className="track-head" style={{ width: HEAD_W }}>
                  <span className="track-name" title={track.kind === 'video' ? tx('Видеодорожка: чем выше, тем ближе к зрителю') : tx('Аудиодорожка')}>{track.name}</span>
                  <span className="track-tools">
                    {track.kind === 'video' && (
                      <IconButton title={track.hidden ? tx('Показать дорожку') : tx('Скрыть дорожку')} active={track.hidden} onClick={() => patchTrack(track.id, { hidden: !track.hidden })}>
                        {track.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
                      </IconButton>
                    )}
                    <IconButton title={track.muted ? tx('Включить звук дорожки') : tx('Заглушить дорожку')} active={track.muted} onClick={() => patchTrack(track.id, { muted: !track.muted })}>
                      {track.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                    </IconButton>
                    <IconButton title={track.locked ? tx('Разблокировать') : tx('Заблокировать от правок')} active={track.locked} onClick={() => patchTrack(track.id, { locked: !track.locked })}>
                      {track.locked ? <Lock size={14} /> : <LockOpen size={14} />}
                    </IconButton>
                    <IconButton title={tx('Удалить дорожку')} className="track-del" onClick={() => dropTrack(track)}><X size={13} /></IconButton>
                  </span>
                </div>
                <div
                  className="tl-lane"
                  style={{ width: contentW }}
                  onPointerDown={onLaneDown}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => onDrop(e, track)}
                >
                  {(byTrack.get(track.id) ?? []).map((c) => (
                    <ClipView key={c.id} clip={c} asset={c.assetId ? assets.get(c.assetId) : undefined} zoom={zoom} height={h} selected={selected.has(c.id)} error={errors[c.id]} onDown={onClipDown} onTrim={onTrim} />
                  ))}
                </div>
              </div>
            );
          })}
          {project.clips.length === 0 && (
            <div className="tl-empty" style={{ left: HEAD_W + 24 }}>
              {tx('Перетащите сюда видео из «Медиа» — или напишите AI справа, что нужно смонтировать')}
            </div>
          )}
          <MarkerLines zoom={zoom} left={view.left} width={view.width} />
          <HoverLine scrollLeft={view.left} />
          <Playhead scroller={scroller} scrollLeft={view.left} />
        </div>
      </div>
    </div>
  );
}
