// Переходы между двумя клипами встык на одной дорожке. Переход принадлежит второму клипу (clip.transition),
// стоит по центру стыка и длится duration секунд: первую половину первый клип «доигрывает» за свой край,
// вторую — второй клип «начинается заранее». Если запаса исходника нет, крайний кадр замирает.
import type { Clip, Project } from '../types';
import { clamp, ease } from './ease';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Layer = OffscreenCanvas;

export const TRANSITION_TYPES = [
  'dissolve', 'dipBlack', 'dipWhite', 'pushLeft', 'pushRight', 'pushUp', 'pushDown', 'wipeLeft', 'wipeRight', 'wipeUp', 'wipeDown',
  'iris', 'zoomIn', 'zoomOut', 'whipLeft', 'whipRight', 'spin', 'blur', 'glitch', 'pixelate',
] as const;
export type TransitionType = (typeof TRANSITION_TYPES)[number];

export interface ActiveTransition { a: Clip; b: Clip; k: number; type: string; cut: number; half: number }

const VISUAL = ['video', 'image', 'text', 'component'];

/** Клип, стоящий встык прямо перед данным на той же дорожке */
export function prevAdjacent(p: Project, b: Clip): Clip | undefined {
  const tol = 1.5 / p.fps;
  return p.clips.find((c) => c.id !== b.id && c.trackId === b.trackId && VISUAL.includes(c.type) && Math.abs(c.start + c.duration - b.start) <= tol);
}

/** Половина длительности перехода клипа b (0 — перехода нет или он сейчас невозможен) */
export function transitionHalf(p: Project, b: Clip): number {
  const tr = b.transition;
  if (!tr || !VISUAL.includes(b.type)) return 0;
  const a = prevAdjacent(p, b);
  if (!a) return 0;
  return Math.max(0, Math.min(tr.duration, a.duration, b.duration, 5)) / 2;
}

/** Отрезок времени, в котором клип нужен для отрисовки: с учётом переходов на обоих краях */
export function clipWindow(p: Project, c: Clip): [number, number] {
  let from = c.start, to = c.start + c.duration;
  const own = transitionHalf(p, c);
  if (own) from -= own;
  if (VISUAL.includes(c.type)) {
    const tol = 1.5 / p.fps;
    const next = p.clips.find((n) => n.id !== c.id && n.trackId === c.trackId && n.transition && Math.abs(n.start - to) <= tol);
    if (next) to += transitionHalf(p, next);
  }
  return [from, to];
}

/** Переход, который идёт на дорожке в момент t */
export function transitionAt(p: Project, trackId: string, t: number): ActiveTransition | null {
  for (const b of p.clips) {
    if (b.trackId !== trackId || !b.transition) continue;
    const half = transitionHalf(p, b);
    if (!half || t < b.start - half || t >= b.start + half) continue;
    const a = prevAdjacent(p, b);
    if (!a) continue;
    return { a, b, k: clamp((t - (b.start - half)) / (2 * half)), type: b.transition.type, cut: b.start, half };
  }
  return null;
}

const pool: Layer[] = [];
/** Временный холст размером с целевой (в его же пикселях) */
export function scratch(i: number, w: number, h: number): { canvas: Layer; ctx: OffscreenCanvasRenderingContext2D } {
  let c = pool[i];
  if (!c || c.width !== w || c.height !== h) c = pool[i] = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.clearRect(0, 0, w, h);
  return { canvas: c, ctx };
}

const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
};

/**
 * Свести два слоя в кадр. a — уходящий клип, b — приходящий (оба размером с кадр, прозрачные вне клипа),
 * k — ход перехода 0..1. ctx настроен в пикселях проекта; W, H — размер кадра проекта; px — пикселей холста на пиксель проекта.
 */
export function composeTransition(ctx: Ctx, type: string, a: Layer, b: Layer, k: number, W: number, H: number, px: number): void {
  const draw = (img: Layer, alpha = 1, dx = 0, dy = 0, scale = 1, rot = 0) => {
    if (alpha <= 0.001) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    if (scale !== 1 || rot) {
      ctx.translate(W / 2 + dx, H / 2 + dy);
      if (rot) ctx.rotate(rot);
      ctx.scale(scale, scale);
      ctx.drawImage(img, -W / 2, -H / 2, W, H);
    } else ctx.drawImage(img, dx, dy, W, H);
    ctx.restore();
  };
  /** третий слой для сведения: рисуем в пикселях холста */
  const mix = (fn: (m: OffscreenCanvasRenderingContext2D, w: number, h: number) => void) => {
    const s = scratch(2, a.width, a.height);
    fn(s.ctx, a.width, a.height);
    ctx.drawImage(s.canvas, 0, 0, W, H);
  };
  const e = ease.inOutCubic(k);

  switch (type) {
    case 'dipBlack':
    case 'dipWhite': {
      draw(k < 0.5 ? a : b);
      ctx.save();
      ctx.globalAlpha *= 1 - Math.abs(k - 0.5) * 2;
      ctx.fillStyle = type === 'dipBlack' ? '#000' : '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      break;
    }
    case 'pushLeft': draw(a, 1, -e * W, 0); draw(b, 1, (1 - e) * W, 0); break;
    case 'pushRight': draw(a, 1, e * W, 0); draw(b, 1, -(1 - e) * W, 0); break;
    case 'pushUp': draw(a, 1, 0, -e * H); draw(b, 1, 0, (1 - e) * H); break;
    case 'pushDown': draw(a, 1, 0, e * H); draw(b, 1, 0, -(1 - e) * H); break;
    case 'wipeLeft':
    case 'wipeRight':
    case 'wipeUp':
    case 'wipeDown': {
      draw(a);
      mix((m, w, h) => {
        m.drawImage(b, 0, 0);
        // мягкая кромка шириной 8 % кадра
        const horizontal = type === 'wipeLeft' || type === 'wipeRight';
        const size = horizontal ? w : h;
        const soft = size * 0.08;
        const reverse = type === 'wipeLeft' || type === 'wipeUp';
        const edge = (reverse ? 1 - e : e) * (size + soft) - soft / 2;
        const g = horizontal ? m.createLinearGradient(edge - soft / 2, 0, edge + soft / 2, 0) : m.createLinearGradient(0, edge - soft / 2, 0, edge + soft / 2);
        g.addColorStop(0, reverse ? 'rgba(0,0,0,0)' : '#000');
        g.addColorStop(1, reverse ? '#000' : 'rgba(0,0,0,0)');
        m.globalCompositeOperation = 'destination-in';
        m.fillStyle = g;
        m.fillRect(0, 0, w, h);
      });
      break;
    }
    case 'iris': {
      draw(a);
      ctx.save();
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, e * Math.hypot(W, H) * 0.52, 0, Math.PI * 2);
      ctx.clip();
      draw(b);
      ctx.restore();
      break;
    }
    case 'zoomIn': {
      // уходящий кадр наезжает и тает, приходящий вырастает из центра
      draw(a, 1, 0, 0, 1 + ease.inCubic(k) * 0.7);
      draw(b, clamp(k * 1.6), 0, 0, 0.6 + 0.4 * ease.outCubic(k));
      break;
    }
    case 'zoomOut': {
      draw(b, 1, 0, 0, 1.3 - 0.3 * ease.outCubic(k));
      draw(a, clamp(1 - k * 1.6), 0, 0, 1 - ease.inCubic(k) * 0.4);
      break;
    }
    case 'whipLeft':
    case 'whipRight': {
      // быстрый сдвиг со смазом: несколько полупрозрачных копий вдоль движения
      const dir = type === 'whipLeft' ? -1 : 1;
      const speed = Math.sin(Math.PI * k);
      const smear = speed * W * 0.22;
      const n = smear > W * 0.01 ? 7 : 1;
      for (let i = 0; i < n; i++) {
        const o = n === 1 ? 0 : (i / (n - 1) - 0.5) * smear;
        const alpha = n === 1 ? 1 : i === 0 ? 1 : 1 / (i + 1);
        draw(a, alpha, dir * e * W + o, 0);
        draw(b, alpha, -dir * (1 - e) * W + o, 0);
      }
      break;
    }
    case 'spin': {
      draw(b, clamp(k * 2 - 0.6), 0, 0, 1.4 - 0.4 * ease.outCubic(k), (1 - ease.outCubic(k)) * -0.9);
      draw(a, clamp(1.6 - k * 2), 0, 0, 1 + ease.inCubic(k) * 0.4, ease.inCubic(k) * 0.9);
      break;
    }
    case 'blur': {
      const amount = (1 - Math.abs(k - 0.5) * 2) * 36 * px;
      ctx.save();
      if (amount > 0.3) ctx.filter = `blur(${amount.toFixed(1)}px)`;
      draw(a, 1 - e);
      ctx.globalCompositeOperation = 'lighter';
      draw(b, e);
      ctx.restore();
      break;
    }
    case 'glitch': {
      const src = k < 0.5 ? a : b;
      const power = 1 - Math.abs(k - 0.5) * 2;
      const step = Math.floor(k * 14);
      const rows = 12;
      for (let i = 0; i < rows; i++) {
        const off = (hash(step * 31 + i) - 0.5) * W * 0.16 * power * (hash(step * 7 + i * 3) > 0.45 ? 1 : 0);
        ctx.drawImage(src, 0, (i * src.height) / rows, src.width, src.height / rows, off, (i * H) / rows, W, H / rows + 0.5);
      }
      if (power > 0.2) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha *= 0.35 * power;
        draw(k < 0.5 ? b : a, 1, (hash(step) - 0.5) * W * 0.06, 0);
        ctx.restore();
      }
      break;
    }
    case 'pixelate': {
      const src = k < 0.5 ? a : b;
      const power = 1 - Math.abs(k - 0.5) * 2;
      const cell = 1 + power * 0.05 * Math.max(src.width, src.height);
      const w = Math.max(2, Math.round(src.width / cell)), h = Math.max(2, Math.round(src.height / cell));
      const s = scratch(2, w, h);
      s.ctx.drawImage(src, 0, 0, w, h);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(s.canvas, 0, 0, W, H);
      ctx.restore();
      break;
    }
    default:
      // dissolve и всё незнакомое: сумма с весами, чтобы непрозрачные кадры не просвечивали
      mix((m) => {
        m.globalAlpha = 1 - k;
        m.drawImage(a, 0, 0);
        m.globalCompositeOperation = 'lighter';
        m.globalAlpha = k;
        m.drawImage(b, 0, 0);
      });
  }
}
