// Отрисовка кадра. Одна и та же функция рисует превью и кадры экспорта —
// поэтому на выходе получается ровно то, что видно в редакторе.
import type { Asset, Clip, Filters, Project, TextStyle } from '../types';
import { clamp, ease, evalKeyframes, lerp } from './ease';
import { DEFAULT_FILTERS, DEFAULT_TEXT } from '../state/ops';
import { composeTransition, scratch, transitionAt, transitionHalf } from './transitions';

export interface FrameSources {
  video(clip: Clip, asset: Asset, srcTime: number): CanvasImageSource | null;
  image(asset: Asset): CanvasImageSource | null;
  component(clip: Clip, localT: number): CanvasImageSource | null;
  /**
   * Готовый слой клипа с эффектами (размером с кадр). null — ещё не готов (клип пока не рисуем),
   * undefined — эффект не сработал (рисуем клип без него).
   */
  layer?(clip: Clip, t: number): CanvasImageSource | null | undefined;
}

export interface Box {
  /** центр в пикселях проекта */
  cx: number;
  cy: number;
  /** размер с учётом масштаба */
  w: number;
  h: number;
  rotation: number;
  opacity: number;
  blur: number;
  /** доля показанного текста (эффект печатной машинки) */
  reveal: number;
}

let measureCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
function mctx() {
  if (!measureCtx) measureCtx = new OffscreenCanvas(8, 8).getContext('2d')!;
  return measureCtx;
}

export function fontString(s: TextStyle): string {
  return `${s.italic ? 'italic ' : ''}${s.weight} ${s.size}px "${s.font}", "Segoe UI", sans-serif`;
}

export interface TextLayout { lines: string[]; widths: number[]; width: number; height: number; lineH: number }

const layoutCache = new Map<string, TextLayout>();

export function layoutText(s: TextStyle, maxWidthPx: number): TextLayout {
  const key = `${s.content}|${s.font}|${s.size}|${s.weight}|${s.italic}|${s.upper}|${s.letterSpacing}|${s.lineHeight}|${Math.round(maxWidthPx)}`;
  const hit = layoutCache.get(key);
  if (hit) return hit;
  const ctx = mctx();
  ctx.font = fontString(s);
  (ctx as unknown as { letterSpacing: string }).letterSpacing = `${s.letterSpacing}px`;
  const content = s.upper ? s.content.toUpperCase() : s.content;
  const lines: string[] = [];
  for (const para of content.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const probe = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(probe).width > maxWidthPx) {
        lines.push(line);
        line = word;
      } else {
        line = probe;
      }
    }
    lines.push(line);
  }
  const widths = lines.map((l) => ctx.measureText(l).width);
  const lineH = s.size * s.lineHeight;
  const out: TextLayout = { lines, widths, width: Math.max(1, ...widths), height: Math.max(lineH, lines.length * lineH), lineH };
  if (layoutCache.size > 500) layoutCache.clear();
  layoutCache.set(key, out);
  return out;
}

/** Размер клипа в пикселях проекта до применения scale */
export function naturalSize(p: Project, c: Clip): { w: number; h: number } {
  if (c.type === 'text') {
    const s = c.text ?? DEFAULT_TEXT;
    const l = layoutText(s, p.width * s.maxWidth);
    const pad = s.bg ? s.bgPad * 2 : 0;
    return { w: l.width + pad, h: l.height + pad };
  }
  if (c.type === 'component') return { w: p.width, h: p.height };
  const a = p.assets.find((x) => x.id === c.assetId);
  const aw = (a?.width || p.width) * (1 - c.crop.l - c.crop.r);
  const ah = (a?.height || p.height) * (1 - c.crop.t - c.crop.b);
  const k = c.fit === 'cover' ? Math.max(p.width / aw, p.height / ah) : Math.min(p.width / aw, p.height / ah);
  return { w: aw * k, h: ah * k };
}

/** Положение клипа в кадре в момент t (секунды таймлайна) */
export function clipBox(p: Project, c: Clip, t: number): Box {
  // во время перехода клип рисуется и за своими краями: положение берём с края,
  // а собственные появление и уход на стыке с переходом не играют
  const lt = Math.min(Math.max(0, t - c.start), c.duration);
  const skipIn = Boolean(c.transition) && transitionHalf(p, c) > 0;
  const tol = 1.5 / p.fps;
  const skipOut = p.clips.some((n) => n.transition && n.trackId === c.trackId && n.id !== c.id && Math.abs(n.start - (c.start + c.duration)) <= tol && transitionHalf(p, n) > 0);
  const kf = c.keyframes;
  let x = evalKeyframes(kf.x, lt, c.x) * p.width;
  let y = evalKeyframes(kf.y, lt, c.y) * p.height;
  let scale = evalKeyframes(kf.scale, lt, c.scale);
  const rotation = evalKeyframes(kf.rotation, lt, c.rotation);
  let opacity = clamp(evalKeyframes(kf.opacity, lt, c.opacity));
  let blur = 0;
  let reveal = 1;

  const apply = (type: string, k: number) => {
    // k: 0 — клип ещё не появился, 1 — полностью на месте
    const e = ease.outCubic(k);
    switch (type) {
      case 'fade': opacity *= k; break;
      case 'slideUp': y += (1 - e) * p.height * 0.12; opacity *= clamp(k * 2); break;
      case 'slideDown': y -= (1 - e) * p.height * 0.12; opacity *= clamp(k * 2); break;
      case 'slideLeft': x += (1 - e) * p.width * 0.18; opacity *= clamp(k * 2); break;
      case 'slideRight': x -= (1 - e) * p.width * 0.18; opacity *= clamp(k * 2); break;
      case 'zoomIn': scale *= lerp(0.7, 1, e); opacity *= clamp(k * 2); break;
      case 'zoomOut': scale *= lerp(1.35, 1, e); opacity *= clamp(k * 2); break;
      case 'pop': scale *= Math.max(0, ease.outBack(k)); opacity *= clamp(k * 3); break;
      case 'blur': blur += (1 - e) * 28; opacity *= clamp(k * 1.5); break;
      case 'typewriter': reveal = Math.min(reveal, k); break;
    }
  };
  if (!skipIn && c.animIn.type !== 'none' && c.animIn.duration > 0 && lt < c.animIn.duration) apply(c.animIn.type, clamp(lt / c.animIn.duration));
  const left = c.duration - lt;
  if (!skipOut && c.animOut.type !== 'none' && c.animOut.duration > 0 && left < c.animOut.duration) {
    apply(c.animOut.type === 'typewriter' ? 'fade' : c.animOut.type, clamp(left / c.animOut.duration));
  }

  const n = naturalSize(p, c);
  return { cx: x, cy: y, w: n.w * scale, h: n.h * scale, rotation, opacity, blur, reveal };
}

function filterString(f: Filters, extraBlur: number, pxScale: number): string {
  const parts: string[] = [];
  if (f.brightness !== DEFAULT_FILTERS.brightness) parts.push(`brightness(${f.brightness})`);
  if (f.contrast !== DEFAULT_FILTERS.contrast) parts.push(`contrast(${f.contrast})`);
  if (f.saturate !== DEFAULT_FILTERS.saturate) parts.push(`saturate(${f.saturate})`);
  if (f.hue) parts.push(`hue-rotate(${f.hue}deg)`);
  if (f.grayscale) parts.push(`grayscale(${f.grayscale})`);
  if (f.sepia) parts.push(`sepia(${f.sepia})`);
  if (f.invert) parts.push(`invert(${f.invert})`);
  const blur = (f.blur + extraBlur) * pxScale;
  if (blur > 0.05) parts.push(`blur(${blur.toFixed(2)}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function drawText(ctx: Ctx, p: Project, c: Clip, box: Box, pxScale: number) {
  const s = c.text ?? DEFAULT_TEXT;
  const l = layoutText(s, p.width * s.maxWidth);
  const n = naturalSize(p, c);
  const k = n.w > 0 ? box.w / n.w : 1;
  ctx.scale(k, k);
  const pad = s.bg ? s.bgPad : 0;
  const left = -n.w / 2, top = -n.h / 2;
  if (s.bg) {
    ctx.fillStyle = s.bg;
    ctx.beginPath();
    ctx.roundRect(left, top, n.w, n.h, Math.min(s.bgRadius, n.w / 2, n.h / 2));
    ctx.fill();
  }
  ctx.font = fontString(s);
  (ctx as unknown as { letterSpacing: string }).letterSpacing = `${s.letterSpacing}px`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const total = l.lines.reduce((m, x) => m + x.length, 0);
  let budget = box.reveal >= 1 ? Infinity : Math.floor(total * box.reveal);
  const shadowOn = Boolean(s.shadow) && (s.shadowBlur > 0 || s.shadowX !== 0 || s.shadowY !== 0);
  const setShadow = (on: boolean) => {
    ctx.shadowColor = on ? s.shadow : 'transparent';
    ctx.shadowBlur = on ? s.shadowBlur * pxScale * k : 0;
    ctx.shadowOffsetX = on ? s.shadowX * pxScale * k : 0;
    ctx.shadowOffsetY = on ? s.shadowY * pxScale * k : 0;
  };
  l.lines.forEach((full, i) => {
    if (budget <= 0) return;
    const line = budget >= full.length ? full : full.slice(0, budget);
    budget -= full.length;
    const lw = l.widths[i];
    const x = s.align === 'left' ? left + pad : s.align === 'right' ? left + n.w - pad - lw : -lw / 2;
    const y = top + pad + l.lineH * (i + 0.5);
    if (s.strokeWidth > 0 && s.stroke) {
      setShadow(shadowOn);
      ctx.strokeStyle = s.stroke;
      ctx.lineWidth = s.strokeWidth * 2;
      ctx.strokeText(line, x, y);
      setShadow(false);
      ctx.fillStyle = s.color;
      ctx.fillText(line, x, y);
    } else {
      setShadow(shadowOn);
      ctx.fillStyle = s.color;
      ctx.fillText(line, x, y);
      setShadow(false);
    }
  });
}

function sourceSize(src: CanvasImageSource): { w: number; h: number } {
  const v = src as HTMLVideoElement;
  if (v.videoWidth) return { w: v.videoWidth, h: v.videoHeight };
  const i = src as HTMLImageElement;
  if (i.naturalWidth) return { w: i.naturalWidth, h: i.naturalHeight };
  const b = src as ImageBitmap;
  return { w: b.width, h: b.height };
}

export interface DrawOptions {
  /** сколько пикселей холста приходится на пиксель проекта */
  pxScale: number;
  /** не рисовать фон (для прозрачных кадров) */
  noBackground?: boolean;
}

/**
 * Нарисовать один клип. plain — «чистый слой»: без прозрачности и режима наложения
 * (их добавит тот, кто потом положит слой в кадр — так готовится вход для эффектов).
 * Возвращает false, если исходник клипа ещё не готов.
 */
export function drawClip(ctx: Ctx, p: Project, c: Clip, t: number, box: Box, src: FrameSources, opts: DrawOptions, plain = false): boolean {
  let source: CanvasImageSource | null = null;
  if (c.type === 'video' || c.type === 'image') {
    const a = p.assets.find((x) => x.id === c.assetId);
    if (!a) return false;
    source = c.type === 'video' ? src.video(c, a, c.in + (t - c.start) * c.speed) : src.image(a);
    if (!source) return false;
  } else if (c.type === 'component') {
    source = src.component(c, c.in + (t - c.start));
    if (!source) return false;
  }

  ctx.save();
  if (!plain) {
    ctx.globalAlpha = box.opacity;
    if (c.blend && c.blend !== 'normal') ctx.globalCompositeOperation = c.blend as GlobalCompositeOperation;
  }
  const filter = filterString(c.filters, box.blur, opts.pxScale);
  if (filter !== 'none') ctx.filter = filter;
  ctx.translate(box.cx, box.cy);
  if (box.rotation) ctx.rotate((box.rotation * Math.PI) / 180);
  if (c.flipH || c.flipV) ctx.scale(c.flipH ? -1 : 1, c.flipV ? -1 : 1);

  if (c.type === 'text') {
    drawText(ctx, p, c, box, opts.pxScale);
  } else if (source) {
    const sz = sourceSize(source);
    if (sz.w > 0 && sz.h > 0) {
      const sx = c.type === 'component' ? 0 : sz.w * c.crop.l;
      const sy = c.type === 'component' ? 0 : sz.h * c.crop.t;
      const sw = c.type === 'component' ? sz.w : sz.w * (1 - c.crop.l - c.crop.r);
      const sh = c.type === 'component' ? sz.h : sz.h * (1 - c.crop.t - c.crop.b);
      try {
        ctx.drawImage(source, sx, sy, sw, sh, -box.w / 2, -box.h / 2, box.w, box.h);
      } catch {
        /* кадр ещё не готов */
      }
    }
  }
  ctx.restore();
  return true;
}

/** Нарисовать кадр проекта. Трансформация ctx уже должна переводить пиксели проекта в пиксели холста. */
export function drawFrame(ctx: Ctx, p: Project, t: number, src: FrameSources, opts: DrawOptions): void {
  ctx.save();
  if (!opts.noBackground) {
    ctx.fillStyle = p.background || '#000';
    ctx.fillRect(0, 0, p.width, p.height);
  } else {
    ctx.clearRect(0, 0, p.width, p.height);
  }
  ctx.beginPath();
  ctx.rect(0, 0, p.width, p.height);
  ctx.clip();

  /** Клип со всеми его свойствами — в указанный холст */
  const paint = (ctx: Ctx, c: Clip) => {
      const box = clipBox(p, c, t);
      if (box.opacity <= 0.001 || box.w <= 0 || box.h <= 0) return;

      if (c.effects?.length && src.layer) {
        // клип с эффектами: в кадр ложится уже обработанный слой размером с кадр
        const layer = src.layer(c, t);
        if (layer === null) return;
        if (layer) {
          ctx.save();
          ctx.globalAlpha = box.opacity;
          if (c.blend && c.blend !== 'normal') ctx.globalCompositeOperation = c.blend as GlobalCompositeOperation;
          try {
            ctx.drawImage(layer, 0, 0, p.width, p.height);
          } catch {
            /* слой ещё не готов */
          }
          ctx.restore();
          return;
        }
        // undefined — эффект сломан: показываем клип как есть
      }
      drawClip(ctx, p, c, t, box, src, opts);
  };

  // снизу вверх: последняя видеодорожка в списке — самая нижняя
  for (let ti = p.tracks.length - 1; ti >= 0; ti--) {
    const track = p.tracks[ti];
    if (track.kind !== 'video' || track.hidden) continue;
    const tr = transitionAt(p, track.id, t);
    if (tr) {
      // переход: оба клипа рисуются в отдельные слои и сводятся
      const target = ctx.canvas;
      const m = ctx.getTransform();
      const la = scratch(0, target.width, target.height), lb = scratch(1, target.width, target.height);
      la.ctx.setTransform(m);
      lb.ctx.setTransform(m);
      paint(la.ctx, tr.a);
      paint(lb.ctx, tr.b);
      composeTransition(ctx, tr.type, la.canvas, lb.canvas, tr.k, p.width, p.height, opts.pxScale);
    }
    for (const c of p.clips) {
      if (c.trackId !== track.id || t < c.start || t >= c.start + c.duration) continue;
      if (tr && (c.id === tr.a.id || c.id === tr.b.id)) continue;
      paint(ctx, c);
    }
  }
  ctx.restore();
}

/** Громкость клипа в момент t с учётом затуханий */
export function clipGain(p: Project, c: Clip, t: number): number {
  const track = p.tracks.find((x) => x.id === c.trackId);
  if (!track || track.muted || c.muted) return 0;
  const lt = t - c.start;
  let g = evalKeyframes(c.keyframes.volume, lt, c.volume);
  if (c.fadeIn > 0 && lt < c.fadeIn) g *= clamp(lt / c.fadeIn);
  const left = c.duration - lt;
  if (c.fadeOut > 0 && left < c.fadeOut) g *= clamp(left / c.fadeOut);
  return Math.max(0, g);
}

/** Самый верхний видимый клип под точкой (координаты в пикселях проекта) */
export function hitTest(p: Project, t: number, px: number, py: number): Clip | null {
  for (const track of p.tracks) {
    if (track.kind !== 'video' || track.hidden || track.locked) continue;
    for (const c of p.clips) {
      if (c.trackId !== track.id || t < c.start || t >= c.start + c.duration) continue;
      const b = clipBox(p, c, t);
      const rad = (-b.rotation * Math.PI) / 180;
      const dx = px - b.cx, dy = py - b.cy;
      const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
      const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
      if (Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2) return c;
    }
  }
  return null;
}
