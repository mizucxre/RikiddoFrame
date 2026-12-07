import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Camera, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, Pause, Play, Grid3x3 } from 'lucide-react';
import { api } from '../api';
import { saveCover } from '../features';
import { useStore, getState } from '../state/store';
import { engine } from '../engine/engine';
import { clipBox, hitTest } from '../engine/draw';
import { isVisual, projectDuration, KF_PROPS } from '../state/ops';
import { stepFrames } from '../actions';
import { IconButton, formatTime, trackPointer, winOf } from './kit';
import { PopOutButton } from './Dock';
import type { Clip } from '../types';
import { tx } from '../i18n';

const SNAP = 0.012;

function shiftPosition(c: Clip, x: number, y: number) {
  const dx = x - c.x, dy = y - c.y;
  c.x = x;
  c.y = y;
  if (c.keyframes.x) c.keyframes.x = c.keyframes.x.map((k) => ({ ...k, v: k.v + dx }));
  if (c.keyframes.y) c.keyframes.y = c.keyframes.y.map((k) => ({ ...k, v: k.v + dy }));
}

function Timecode() {
  const time = useStore((s) => s.time);
  const fps = useStore((s) => s.project.fps);
  const duration = useStore((s) => projectDuration(s.project));
  return (
    <span className="timecode" aria-label={tx('Время')}>
      <b>{formatTime(time, fps)}</b>
      <span>/ {formatTime(duration, fps)}</span>
    </span>
  );
}

function SelectionBox({ k }: { k: number }) {
  const project = useStore((s) => s.project);
  const time = useStore((s) => s.time);
  const selection = useStore((s) => s.selection);
  const playing = useStore((s) => s.playing);
  const skimming = useStore((s) => s.hoverTime !== null);
  if (playing || skimming || selection.length !== 1) return null;
  const c = project.clips.find((x) => x.id === selection[0]);
  if (!c || !isVisual(c) || time < c.start || time >= c.start + c.duration) return null;
  const track = project.tracks.find((t) => t.id === c.trackId);
  if (!track || track.hidden) return null;
  const b = clipBox(project, c, time);

  const startScale = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const stage = (e.currentTarget as HTMLElement).closest('.stage') as HTMLElement;
    const rect = stage.getBoundingClientRect();
    const cx = rect.left + b.cx * k, cy = rect.top + b.cy * k;
    const d0 = Math.max(4, Math.hypot(e.clientX - cx, e.clientY - cy));
    const s0 = c.scale;
    const kf0 = c.keyframes.scale;
    const st = getState();
    st.gestureStart();
    const move = (ev: PointerEvent) => {
      const ratio = Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0;
      st.gestureUpdate((d) => {
        const dc = d.clips.find((x) => x.id === c.id);
        if (!dc) return;
        dc.scale = Math.max(0.02, Math.round(s0 * ratio * 1000) / 1000);
        if (kf0) dc.keyframes.scale = kf0.map((kf) => ({ ...kf, v: kf.v * ratio }));
      });
    };
    trackPointer(e, move, () => getState().gestureEnd());
  };

  return (
    <div
      className="sel-box"
      style={{ left: (b.cx - b.w / 2) * k, top: (b.cy - b.h / 2) * k, width: b.w * k, height: b.h * k, transform: b.rotation ? `rotate(${b.rotation}deg)` : undefined }}
    >
      {(['nw', 'ne', 'sw', 'se'] as const).map((pos) => (
        <span key={pos} className={`sel-handle ${pos}`} onPointerDown={startScale} />
      ))}
    </div>
  );
}

export function Preview() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pw = useStore((s) => s.project.width);
  const ph = useStore((s) => s.project.height);
  const fps = useStore((s) => s.project.fps);
  const playing = useStore((s) => s.playing);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [guides, setGuides] = useState({ v: false, h: false });
  // разметка поверх кадра: нет → безопасные зоны → сетка третей
  const [overlay, setOverlay] = useState<'off' | 'safe' | 'grid'>(() => (localStorage.getItem('rikiddo.overlay') as 'off' | 'safe' | 'grid') || 'off');
  const nextOverlay = () => {
    const next = overlay === 'off' ? 'safe' : overlay === 'safe' ? 'grid' : 'off';
    setOverlay(next);
    localStorage.setItem('rikiddo.overlay', next);
  };

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const fit = () => {
      const availW = el.clientWidth - 24, availH = el.clientHeight - 24;
      if (availW <= 0 || availH <= 0) return;
      const k = Math.min(availW / pw, availH / ph);
      setSize({ w: Math.floor(pw * k), h: Math.floor(ph * k) });
    };
    fit();
    const ro = new (winOf(el) as Window & typeof globalThis).ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pw, ph]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size.w) return;
    const dpr = Math.min(2, winOf(canvas).devicePixelRatio || 1);
    const k = Math.min(1, (size.w * dpr) / pw);
    canvas.width = Math.max(2, Math.round(pw * k));
    canvas.height = Math.max(2, Math.round(ph * k));
    engine.attach(canvas);
    engine.invalidate();
  }, [size.w, size.h, pw, ph]);

  useEffect(() => useStore.subscribe((s, prev) => {
    if (s.project !== prev.project) engine.invalidate();
  }), []);

  const k = size.w / pw;

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const st = getState();
    const rect = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - rect.left) / k, py = (e.clientY - rect.top) / k;
    const hit = hitTest(st.project, st.time, px, py);
    if (!hit) {
      st.select([]);
      return;
    }
    if (e.shiftKey) {
      st.select([hit.id], true);
      return;
    }
    if (!st.selection.includes(hit.id)) st.select([hit.id]);
    const x0 = hit.x, y0 = hit.y;
    const sx = e.clientX, sy = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      if (!moved) {
        moved = true;
        st.gestureStart();
      }
      let nx = x0 + dx / k / pw, ny = y0 + dy / k / ph;
      const snapV = !ev.altKey && Math.abs(nx - 0.5) < SNAP, snapH = !ev.altKey && Math.abs(ny - 0.5) < SNAP;
      if (snapV) nx = 0.5;
      if (snapH) ny = 0.5;
      setGuides({ v: snapV, h: snapH });
      st.gestureUpdate((d) => {
        const c = d.clips.find((x) => x.id === hit.id);
        if (c) shiftPosition(c, Math.round(nx * 10000) / 10000, Math.round(ny * 10000) / 10000);
      });
    };
    trackPointer(e, move, () => {
      setGuides({ v: false, h: false });
      if (moved) getState().gestureEnd();
    });
  };

  return (
    <div className="preview">
      <div className="preview-wrap" ref={wrapRef}>
        <div className="stage" style={{ width: size.w, height: size.h }} onPointerDown={onPointerDown}>
          <canvas ref={canvasRef} style={{ width: size.w, height: size.h }} />
          {overlay === 'safe' && (
            <span className={`safe-zone${ph > pw ? ' vertical' : ''}`} title={ph > pw ? tx('За этой рамкой текст могут перекрыть кнопки и подписи TikTok, Reels и Shorts. Границы приблизительные') : tx('Поля 5 %: важное держите внутри рамки')} />
          )}
          {overlay === 'grid' && <span className="thirds" />}
          {guides.v && <span className="guide v" />}
          {guides.h && <span className="guide h" />}
          {size.w > 0 && <SelectionBox k={k} />}
        </div>
      </div>
      <div className="transport">
        <Timecode />
        <div className="transport-buttons">
          <IconButton title={tx('В начало (Home)')} onClick={() => engine.seek(0)}><ChevronFirst size={18} /></IconButton>
          <IconButton title={tx('Кадр назад (←)')} onClick={() => stepFrames(-1)}><ChevronLeft size={18} /></IconButton>
          <button type="button" className="play-btn" onClick={() => engine.toggle()} title={tx('Пуск / пауза (Пробел)')} aria-label={playing ? tx('Пауза') : tx('Пуск')}>
            {playing ? <Pause size={20} /> : <Play size={20} />}
          </button>
          <IconButton title={tx('Кадр вперёд (→)')} onClick={() => stepFrames(1)}><ChevronRight size={18} /></IconButton>
          <IconButton title={tx('В конец (End)')} onClick={() => engine.seek(projectDuration(getState().project))}><ChevronLast size={18} /></IconButton>
        </div>
        <span className="transport-right">
          <span className="format-label">{pw}×{ph} · {fps} {tx('к/с')}</span>
          <IconButton title={overlay === 'off' ? tx('Показать безопасные зоны') : overlay === 'safe' ? tx('Показать сетку третей') : tx('Убрать разметку')} active={overlay !== 'off'} onClick={nextOverlay}><Grid3x3 size={15} /></IconButton>
          <IconButton
            title={tx('Сохранить текущий кадр картинкой — для обложки')}
            onClick={() =>
              void saveCover()
                .then((r) => {
                  getState().toast(tx('Кадр сохранён: {0}', r.file), 'ok');
                  void api('/api/reveal', { body: { file: r.file } }).catch(() => {});
                })
                .catch((e) => getState().toast((e as Error).message, 'error'))
            }
          >
            <Camera size={15} />
          </IconButton>
          <PopOutButton id="preview" />
        </span>
      </div>
    </div>
  );
}

export { KF_PROPS };
