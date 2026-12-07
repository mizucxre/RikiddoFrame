// Операции монтажа. Ими пользуются и интерфейс, и ИИ — поэтому вся проверка входных данных здесь.
import { produce } from 'immer';
import type {
  Anim, AnimType, Asset, Clip, ClipType, ComponentDef, Crop, Filters, Keyframe, KfProp,
  LibItem, ParamDef, Project, TextStyle, Track, TrackKind,
} from '../types';
import { evalKeyframes } from '../engine/ease';
import { tx } from '../i18n';
import { TRANSITION_TYPES, prevAdjacent } from '../engine/transitions';

export const EPS = 1e-4;

export const uid = (prefix = 'c') => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

export const DEFAULT_FILTERS: Filters = {
  brightness: 1, contrast: 1, saturate: 1, hue: 0, blur: 0, grayscale: 0, sepia: 0, invert: 0,
};

export const DEFAULT_TEXT: TextStyle = {
  content: tx('Текст'),
  font: 'Segoe UI',
  size: 96,
  weight: 800,
  italic: false,
  upper: false,
  color: '#ffffff',
  align: 'center',
  lineHeight: 1.15,
  letterSpacing: 0,
  stroke: '#000000',
  strokeWidth: 0,
  shadow: 'rgba(0,0,0,0.55)',
  shadowBlur: 18,
  shadowX: 0,
  shadowY: 4,
  bg: '',
  bgPad: 24,
  bgRadius: 16,
  maxWidth: 0.86,
};

export const ANIM_TYPES: AnimType[] = [
  'none', 'fade', 'slideUp', 'slideDown', 'slideLeft', 'slideRight', 'zoomIn', 'zoomOut', 'pop', 'blur', 'typewriter',
];
export const KF_PROPS: KfProp[] = ['x', 'y', 'scale', 'rotation', 'opacity', 'volume'];

/** Переходы между соседними клипами и анимация появления, которой они делаются */
export const TRANSITIONS: Record<string, AnimType> = {
  crossfade: 'fade', slideLeft: 'slideLeft', slideRight: 'slideRight', slideUp: 'slideUp', slideDown: 'slideDown', zoomIn: 'zoomIn', zoomOut: 'zoomOut', blur: 'blur',
};
export const BLEND_MODES = [
  'normal', 'screen', 'multiply', 'overlay', 'lighten', 'darken', 'color-dodge', 'soft-light', 'hard-light', 'difference',
];
export const FONTS = [
  'Segoe UI', 'Arial', 'Arial Black', 'Bahnschrift', 'Impact', 'Verdana', 'Tahoma', 'Trebuchet MS',
  'Georgia', 'Times New Roman', 'Courier New', 'Consolas', 'Comic Sans MS',
];

const VISUAL: ClipType[] = ['video', 'image', 'text', 'component'];
export const isVisual = (c: Clip) => VISUAL.includes(c.type);
export const hasMedia = (c: Clip) => c.type === 'video' || c.type === 'audio';
export const clipEnd = (c: Clip) => c.start + c.duration;

export function newProject(name = tx('Новый проект'), width = 1080, height = 1920, fps = 30): Project {
  return {
    version: 1,
    id: uid('p'),
    name,
    width,
    height,
    fps,
    background: '#000000',
    assets: [],
    tracks: [
      { id: uid('t'), kind: 'video', name: 'V1', muted: false, hidden: false, locked: false },
      { id: uid('t'), kind: 'audio', name: 'A1', muted: false, hidden: false, locked: false },
    ],
    clips: [],
    markers: [],
  };
}

export function projectDuration(p: Project): number {
  let d = 0;
  for (const c of p.clips) d = Math.max(d, c.start + c.duration);
  return d;
}

export const frameDur = (p: Project) => 1 / p.fps;
export const snapFrame = (p: Project, t: number) => Math.max(0, Math.round(t * p.fps) / p.fps);

export function getClip(p: Project, id: string): Clip {
  const c = p.clips.find((x) => x.id === id);
  if (!c) throw new Error(tx('клип "{0}" не найден', id));
  return c;
}
export function getTrack(p: Project, id: string): Track {
  const t = p.tracks.find((x) => x.id === id || x.name === id);
  if (!t) throw new Error(tx('дорожка "{0}" не найдена', id));
  return t;
}
export function getAsset(p: Project, id: string): Asset {
  const a = p.assets.find((x) => x.id === id);
  if (!a) throw new Error(tx('медиафайл "{0}" не найден в проекте', id));
  return a;
}

export function trackKindFor(type: ClipType): TrackKind {
  return type === 'audio' ? 'audio' : 'video';
}

export function isFree(p: Project, trackId: string, start: number, end: number, ignore?: Set<string>): boolean {
  for (const c of p.clips) {
    if (c.trackId !== trackId || ignore?.has(c.id)) continue;
    if (c.start < end - EPS && c.start + c.duration > start + EPS) return false;
  }
  return true;
}

function blocker(p: Project, trackId: string, start: number, end: number, ignore?: Set<string>): Clip | undefined {
  return p.clips.find(
    (c) => c.trackId === trackId && !ignore?.has(c.id) && c.start < end - EPS && c.start + c.duration > start + EPS,
  );
}

export function addTrack(p: Project, kind: TrackKind, opts: { name?: string; position?: 'top' | 'bottom'; id?: string } = {}): Track {
  const n = p.tracks.filter((t) => t.kind === kind).length + 1;
  const track: Track = {
    id: opts.id && !p.tracks.some((t) => t.id === opts.id) ? opts.id : uid('t'),
    kind,
    name: opts.name || (kind === 'video' ? `V${n}` : `A${n}`),
    muted: false,
    hidden: false,
    locked: false,
  };
  const firstAudio = p.tracks.findIndex((t) => t.kind === 'audio');
  if (kind === 'video') {
    if (opts.position === 'bottom') p.tracks.splice(firstAudio < 0 ? p.tracks.length : firstAudio, 0, track);
    else p.tracks.unshift(track);
  } else if (opts.position === 'top') {
    p.tracks.splice(firstAudio < 0 ? p.tracks.length : firstAudio, 0, track);
  } else {
    p.tracks.push(track);
  }
  return track;
}

/** Подобрать дорожку для нового клипа, если её не указали явно */
export function pickTrack(p: Project, type: ClipType, start: number, end: number, ignore?: Set<string>): string {
  if (type === 'audio') {
    for (const t of p.tracks) {
      if (t.kind === 'audio' && !t.locked && isFree(p, t.id, start, end, ignore)) return t.id;
    }
    return addTrack(p, 'audio').id;
  }
  const video = p.tracks.filter((t) => t.kind === 'video');
  if (type === 'video' || type === 'image') {
    // основная дорожка — нижняя; если занята, поднимаемся выше
    for (let i = video.length - 1; i >= 0; i--) {
      if (!video[i].locked && isFree(p, video[i].id, start, end, ignore)) return video[i].id;
    }
    return addTrack(p, 'video').id;
  }
  // текст и элементы должны оказаться поверх всего, что есть в этом промежутке
  let pick: string | null = null;
  for (const t of video) {
    if (t.locked || !isFree(p, t.id, start, end, ignore)) break;
    pick = t.id;
  }
  return pick ?? addTrack(p, 'video').id;
}

export function makeClip(type: ClipType, partial: Partial<Clip> = {}): Clip {
  const base: Clip = {
    id: uid('c'),
    type,
    trackId: '',
    start: 0,
    duration: 3,
    in: 0,
    speed: 1,
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    x: 0.5,
    y: 0.5,
    scale: 1,
    rotation: 0,
    opacity: 1,
    fit: 'contain',
    flipH: false,
    flipV: false,
    crop: { l: 0, t: 0, r: 0, b: 0 },
    blend: 'normal',
    filters: { ...DEFAULT_FILTERS },
    animIn: { type: 'none', duration: 0.4 },
    animOut: { type: 'none', duration: 0.4 },
    keyframes: {},
  };
  if (type === 'text') base.text = { ...DEFAULT_TEXT };
  return { ...base, ...partial };
}

// ---------- проверка и применение свойств ----------

const num = (v: unknown, name: string): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(tx('"{0}" должно быть числом', name));
  return n;
};
const clampN = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));

function normAnim(v: unknown, prev: Anim, name: string): Anim {
  if (typeof v === 'string') v = { type: v };
  if (!v || typeof v !== 'object') throw new Error(tx('"{0}" должно быть объектом {type, duration}', name));
  const o = v as Record<string, unknown>;
  const type = (o.type ?? prev.type) as AnimType;
  if (!ANIM_TYPES.includes(type)) throw new Error(tx('неизвестная анимация "{0}". Доступны: {1}', type, ANIM_TYPES.join(', ')));
  return { type, duration: clampN(o.duration === undefined ? prev.duration : num(o.duration, `${name}.duration`), 0, 30) };
}

function normKeyframes(v: unknown, prop: string): Keyframe[] {
  if (!Array.isArray(v)) throw new Error(tx('keyframes.{0} должно быть массивом [{t, v, ease}]', prop));
  const out = v.map((k, i) => {
    const o = k as Record<string, unknown>;
    const kf: Keyframe = { t: Math.max(0, num(o.t, `keyframes.${prop}[${i}].t`)), v: num(o.v, `keyframes.${prop}[${i}].v`) };
    if (o.ease) kf.ease = o.ease as Keyframe['ease'];
    return kf;
  });
  return out.sort((a, b) => a.t - b.t);
}

function normParams(v: unknown): ParamDef[] {
  if (!Array.isArray(v)) throw new Error(tx('component.params должно быть массивом'));
  return v.map((raw) => {
    const o = raw as Record<string, unknown>;
    if (!o.key || typeof o.key !== 'string') throw new Error(tx('у каждого параметра должен быть key'));
    const type = (o.type as ParamDef['type']) || (typeof o.default === 'number' ? 'number' : typeof o.default === 'boolean' ? 'boolean' : 'text');
    const def: ParamDef = { key: o.key, type, default: o.default ?? (type === 'number' ? 0 : type === 'boolean' ? false : '') };
    if (typeof o.label === 'string') def.label = o.label;
    for (const k of ['min', 'max', 'step'] as const) if (typeof o[k] === 'number') def[k] = o[k] as number;
    if (Array.isArray(o.options)) def.options = o.options.map(String);
    return def;
  });
}

function normComponent(v: unknown, prev?: ComponentDef): ComponentDef {
  if (!v || typeof v !== 'object') throw new Error(tx('нужен объект {name, code, params, values}'));
  const o = v as Record<string, unknown>;
  const code = o.code === undefined ? prev?.code : String(o.code);
  if (!code) throw new Error(tx('не хватает поля code'));
  const params = o.params === undefined ? prev?.params ?? [] : normParams(o.params);
  const values: Record<string, unknown> = {};
  for (const p of params) values[p.key] = p.default;
  Object.assign(values, prev?.values ?? {}, (o.values as Record<string, unknown>) ?? {});
  return {
    name: o.name === undefined ? prev?.name ?? tx('Элемент') : String(o.name),
    libId: o.libId === undefined ? prev?.libId : (o.libId as string | undefined) || undefined,
    code,
    params,
    values,
  };
}

/** Применить набор свойств к клипу. Время и дорожка обрабатываются отдельно в updateClip. */
export function assignProps(p: Project, c: Clip, set: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(set)) {
    if (v === undefined) continue;
    switch (k) {
      case 'name': c.name = String(v); break;
      case 'speed': c.speed = clampN(num(v, k), 0.1, 16); break;
      case 'volume': c.volume = clampN(num(v, k), 0, 4); break;
      case 'fadeIn': case 'fadeOut': c[k] = Math.max(0, num(v, k)); break;
      case 'x': case 'y': case 'rotation': c[k] = num(v, k); break;
      case 'scale': c.scale = Math.max(0, num(v, k)); break;
      case 'opacity': c.opacity = clampN(num(v, k), 0, 1); break;
      case 'muted': case 'flipH': case 'flipV': c[k] = Boolean(v); break;
      case 'fit':
        if (v !== 'contain' && v !== 'cover') throw new Error(tx('fit: "contain" или "cover"'));
        c.fit = v;
        break;
      case 'blend':
        if (!BLEND_MODES.includes(String(v))) throw new Error(`blend: ${BLEND_MODES.join(', ')}`);
        c.blend = String(v);
        break;
      case 'crop': {
        const o = v as Partial<Crop>;
        for (const side of ['l', 't', 'r', 'b'] as const) {
          if (o[side] !== undefined) c.crop[side] = clampN(num(o[side], `crop.${side}`), 0, 0.95);
        }
        break;
      }
      case 'filters': {
        const o = v as Partial<Filters>;
        for (const f of Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]) {
          if (o[f] !== undefined) c.filters[f] = num(o[f], `filters.${f}`);
        }
        break;
      }
      case 'animIn': c.animIn = normAnim(v, c.animIn, k); break;
      case 'animOut': c.animOut = normAnim(v, c.animOut, k); break;
      case 'keyframes': {
        if (v === null) { c.keyframes = {}; break; }
        for (const [prop, list] of Object.entries(v as Record<string, unknown>)) {
          if (!KF_PROPS.includes(prop as KfProp)) throw new Error(tx('keyframes: свойство "{0}" не анимируется. Доступны: {1}', prop, KF_PROPS.join(', ')));
          if (list === null || (Array.isArray(list) && list.length === 0)) delete c.keyframes[prop as KfProp];
          else c.keyframes[prop as KfProp] = normKeyframes(list, prop);
        }
        break;
      }
      case 'text': {
        if (c.type !== 'text') throw new Error(tx('свойство text есть только у текстовых клипов'));
        const o = typeof v === 'string' ? { content: v } : (v as Partial<TextStyle>);
        const next = { ...(c.text ?? DEFAULT_TEXT) } as Record<string, unknown>;
        for (const [tk, tv] of Object.entries(o)) {
          if (!(tk in DEFAULT_TEXT)) throw new Error(tx('text: неизвестное поле "{0}"', tk));
          const sample = (DEFAULT_TEXT as unknown as Record<string, unknown>)[tk];
          next[tk] = typeof sample === 'number' ? num(tv, `text.${tk}`) : typeof sample === 'boolean' ? Boolean(tv) : String(tv ?? '');
        }
        c.text = next as unknown as TextStyle;
        break;
      }
      case 'component':
        if (c.type !== 'component') throw new Error(tx('свойство component есть только у клипов-элементов'));
        c.component = normComponent(v, c.component);
        break;
      case 'effects': {
        if (c.type === 'audio') throw new Error(tx('эффекты накладываются только на видимые клипы'));
        if (v === null || (Array.isArray(v) && v.length === 0)) {
          delete c.effects;
          break;
        }
        if (!Array.isArray(v)) throw new Error(tx('effects должно быть массивом [{name, code, params, values}]'));
        c.effects = v.map((e, i) => normComponent(e, c.effects?.[i]));
        break;
      }
      case 'values': {
        if (c.type !== 'component' || !c.component) throw new Error(tx('values есть только у клипов-элементов'));
        c.component = { ...c.component, values: { ...c.component.values, ...(v as Record<string, unknown>) } };
        break;
      }
      case 'assetId': {
        const a = getAsset(p, String(v));
        if (a.kind !== c.type) throw new Error(tx('медиафайл {0} — это {1}, а клип — {2}', a.id, a.kind, c.type));
        c.assetId = a.id;
        break;
      }
      case 'id': case 'type': case 'start': case 'duration': case 'in': case 'trackId': case 'track': break;
      default:
        throw new Error(tx('неизвестное свойство клипа "{0}"', k));
    }
  }
}

/** Не дать клипу выйти за пределы исходника */
function fitToAsset(p: Project, c: Clip): string | undefined {
  if (!hasMedia(c) || !c.assetId) return;
  const a = p.assets.find((x) => x.id === c.assetId);
  if (!a || !a.duration) return;
  c.in = clampN(c.in, 0, Math.max(0, a.duration - 1 / p.fps));
  const max = (a.duration - c.in) / c.speed;
  if (c.duration > max + EPS) {
    c.duration = max;
    return tx('длительность обрезана до {0} с — исходник короче', round(max));
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export interface AddSpec extends Record<string, unknown> {
  type: ClipType;
  id?: string;
  trackId?: string;
  start?: number;
  duration?: number;
}

export function addClip(p: Project, spec: AddSpec): { clip: Clip; note?: string } {
  const type = spec.type;
  if (!['video', 'image', 'audio', 'text', 'component'].includes(type)) throw new Error(tx('неизвестный тип клипа "{0}"', type));
  const c = makeClip(type);
  if (spec.id) {
    if (p.clips.some((x) => x.id === spec.id)) throw new Error(tx('клип с id "{0}" уже есть', spec.id));
    c.id = String(spec.id);
  }

  let asset: Asset | undefined;
  if (type === 'video' || type === 'image' || type === 'audio') {
    if (!spec.assetId) throw new Error(tx('для клипа типа {0} нужен assetId', type));
    asset = getAsset(p, String(spec.assetId));
    if (asset.kind !== type && !(type === 'audio' && asset.kind === 'video' && asset.hasAudio)) throw new Error(tx('медиафайл {0} — это {1}, а не {2}', asset.id, asset.kind, type));
    c.assetId = asset.id;
    c.name = asset.name;
  }
  if (type === 'component') {
    c.component = normComponent(spec.component);
    c.name = c.component.name;
  }
  if (spec.in !== undefined) c.in = Math.max(0, num(spec.in, 'in'));

  const { type: _t, id: _i, trackId: _tr, track: _trk, start: _s, duration: _d, in: _in, component: _c, assetId: _a, ...rest } = spec;
  assignProps(p, c, rest);

  if (spec.duration !== undefined) c.duration = num(spec.duration, 'duration');
  else if (asset && asset.duration) c.duration = (asset.duration - c.in) / c.speed;
  else if (type === 'image') c.duration = 5;
  else if (type === 'component') c.duration = 4;
  else c.duration = 3;
  if (c.duration <= 0) throw new Error(tx('duration должна быть больше нуля'));

  const explicitTrack = (spec.trackId ?? spec.track) as string | undefined;
  let track: Track | undefined;
  if (explicitTrack) {
    track = getTrack(p, String(explicitTrack));
    if (track.kind !== trackKindFor(type)) throw new Error(tx('на дорожку {0} ({1}) нельзя положить клип типа {2}', track.name, track.kind, type));
  }

  if (spec.start !== undefined) {
    c.start = snapFrame(p, num(spec.start, 'start'));
  } else if (type === 'text' || type === 'component') {
    throw new Error(tx('для клипа типа {0} нужно указать start', type));
  } else {
    // без start — дописываем в конец дорожки
    const tid = track?.id ?? (type === 'audio'
      ? p.tracks.find((t) => t.kind === 'audio')?.id
      : [...p.tracks].reverse().find((t) => t.kind === 'video')?.id);
    c.start = tid ? p.clips.filter((x) => x.trackId === tid).reduce((m, x) => Math.max(m, clipEnd(x)), 0) : 0;
  }

  let note = fitToAsset(p, c);
  c.duration = Math.max(frameDur(p), c.duration);

  if (track) {
    const b = blocker(p, track.id, c.start, clipEnd(c));
    if (b) throw new Error(tx('на дорожке {0} это место занято клипом {1} ({2}–{3} с). Выберите другое время или не указывайте trackId — дорожка подберётся сама', track.name, b.id, round(b.start), round(clipEnd(b))));
    c.trackId = track.id;
  } else {
    c.trackId = pickTrack(p, type, c.start, clipEnd(c));
  }
  if (type === 'audio' || (type === 'video' && asset && !asset.hasAudio)) note = note; // звук у видео без аудио просто не звучит
  p.clips.push(c);
  return { clip: c, note };
}

function shiftKeyframes(c: Clip, delta: number): void {
  for (const prop of Object.keys(c.keyframes) as KfProp[]) {
    const kfs = c.keyframes[prop];
    if (!kfs?.length) continue;
    const boundary = evalKeyframes(kfs, delta, kfs[0].v);
    const kept = kfs.filter((k) => k.t > delta + EPS).map((k) => ({ ...k, t: k.t - delta }));
    const hadBefore = kfs.some((k) => k.t <= delta + EPS);
    c.keyframes[prop] = hadBefore ? [{ t: 0, v: boundary, ease: lastBefore(kfs, delta)?.ease }, ...kept] : kept;
  }
}
const lastBefore = (kfs: Keyframe[], t: number) => [...kfs].reverse().find((k) => k.t <= t + EPS);

function truncateKeyframes(c: Clip, at: number): void {
  for (const prop of Object.keys(c.keyframes) as KfProp[]) {
    const kfs = c.keyframes[prop];
    if (!kfs?.length) continue;
    const hasAfter = kfs.some((k) => k.t > at + EPS);
    if (!hasAfter) continue;
    const boundary = evalKeyframes(kfs, at, kfs[0].v);
    c.keyframes[prop] = [...kfs.filter((k) => k.t < at - EPS), { t: at, v: boundary }];
  }
}

/** Сдвинуть левый край клипа на newStart, сохранив содержимое на месте */
export function trimStart(p: Project, c: Clip, newStart: number): void {
  const delta = newStart - c.start;
  if (Math.abs(delta) < EPS) return;
  c.in = Math.max(0, c.in + delta * (hasMedia(c) ? c.speed : 1));
  c.duration -= delta;
  c.start = newStart;
  if (delta > 0) shiftKeyframes(c, delta);
  else for (const prop of Object.keys(c.keyframes) as KfProp[]) c.keyframes[prop] = c.keyframes[prop]!.map((k) => ({ ...k, t: k.t - delta }));
}

export function splitClip(p: Project, id: string, at: number): Clip {
  const c = getClip(p, id);
  at = snapFrame(p, at);
  if (at <= c.start + EPS || at >= clipEnd(c) - EPS) {
    throw new Error(tx('точка разреза {0} с вне клипа {1} ({2}–{3} с)', round(at), id, round(c.start), round(clipEnd(c))));
  }
  const off = at - c.start;
  const right: Clip = JSON.parse(JSON.stringify(c));
  right.id = uid('c');
  right.start = at;
  right.duration = c.duration - off;
  right.in = c.in + off * (hasMedia(c) ? c.speed : 1);
  right.animIn = { ...c.animIn, type: 'none' };
  delete right.transition;
  right.fadeIn = 0;
  shiftKeyframes(right, off);

  c.duration = off;
  c.animOut = { ...c.animOut, type: 'none' };
  c.fadeOut = 0;
  truncateKeyframes(c, off);
  p.clips.push(right);
  return right;
}

export function removeClips(p: Project, ids: string[], ripple = false): void {
  const targets = ids.map((id) => getClip(p, id)).sort((a, b) => b.start - a.start);
  for (const c of targets) {
    p.clips = p.clips.filter((x) => x.id !== c.id);
    if (ripple) {
      for (const o of p.clips) {
        if (o.trackId === c.trackId && o.start >= clipEnd(c) - EPS) o.start = Math.max(0, o.start - c.duration);
      }
    }
  }
}

/** Вырезать куски времени. С ripple всё, что правее, сдвигается влево на всех затронутых дорожках. */
export function cutRanges(p: Project, ranges: [number, number][], opts: { ripple?: boolean; trackIds?: string[] } = {}): number {
  const ripple = opts.ripple !== false;
  const norm = ranges
    .map(([a, b]) => [snapFrame(p, Math.min(a, b)), snapFrame(p, Math.max(a, b))] as [number, number])
    .filter(([a, b]) => b - a > EPS)
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const r of norm) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + EPS) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const affected = new Set(
    (opts.trackIds?.length ? opts.trackIds.map((id) => getTrack(p, id)) : p.tracks).filter((t) => !t.locked).map((t) => t.id),
  );
  let removed = 0;
  for (const [a, b] of merged.reverse()) {
    for (const c of [...p.clips]) {
      if (!affected.has(c.trackId) || clipEnd(c) <= a + EPS || c.start >= b - EPS) continue;
      const live = getClip(p, c.id);
      if (live.start < a - EPS && clipEnd(live) > b + EPS) {
        const right = splitClip(p, live.id, b);
        void right;
        live.duration = a - live.start;
        truncateKeyframes(live, live.duration);
      } else if (live.start < a - EPS) {
        live.duration = a - live.start;
        live.animOut = { ...live.animOut, type: 'none' };
        live.fadeOut = 0;
        truncateKeyframes(live, live.duration);
      } else if (clipEnd(live) > b + EPS) {
        trimStart(p, live, b);
        live.animIn = { ...live.animIn, type: 'none' };
        live.fadeIn = 0;
      } else {
        p.clips = p.clips.filter((x) => x.id !== live.id);
      }
    }
    if (ripple) {
      for (const c of p.clips) if (affected.has(c.trackId) && c.start >= b - EPS) c.start = Math.max(0, c.start - (b - a));
      for (const m of p.markers) if (m.t >= b) m.t -= b - a;
    }
    removed += b - a;
  }
  return removed;
}

export function closeGaps(p: Project, trackId?: string): void {
  const tracks = trackId ? [getTrack(p, trackId)] : p.tracks;
  for (const t of tracks) {
    if (t.locked) continue;
    let cursor = 0;
    for (const c of p.clips.filter((x) => x.trackId === t.id).sort((a, b) => a.start - b.start)) {
      c.start = cursor;
      cursor += c.duration;
    }
  }
}

export function updateClip(p: Project, id: string, set: Record<string, unknown>): string | undefined {
  const c = getClip(p, id);
  const before = { start: c.start, duration: c.duration, trackId: c.trackId };
  assignProps(p, c, set);
  if (set.in !== undefined) c.in = Math.max(0, num(set.in, 'in'));
  if (set.start !== undefined) c.start = snapFrame(p, num(set.start, 'start'));
  if (set.duration !== undefined) {
    const d = num(set.duration, 'duration');
    if (d <= 0) throw new Error(tx('duration должна быть больше нуля'));
    c.duration = Math.max(frameDur(p), d);
  }
  const tr = (set.trackId ?? set.track) as string | undefined;
  if (tr !== undefined) {
    const t = getTrack(p, String(tr));
    if (t.kind !== trackKindFor(c.type)) throw new Error(tx('на дорожку {0} ({1}) нельзя положить клип типа {2}', t.name, t.kind, c.type));
    c.trackId = t.id;
  }
  const note = fitToAsset(p, c);
  if (c.start !== before.start || c.duration !== before.duration || c.trackId !== before.trackId) {
    const b = blocker(p, c.trackId, c.start, clipEnd(c), new Set([c.id]));
    if (b) throw new Error(tx('клип {0} наложился бы на клип {1} ({2}–{3} с) на той же дорожке', id, b.id, round(b.start), round(clipEnd(b))));
  }
  return note;
}

const PRESET_KEYS = [
  'speed', 'volume', 'fadeIn', 'fadeOut', 'x', 'y', 'scale', 'rotation', 'opacity', 'fit', 'flipH', 'flipV',
  'crop', 'blend', 'filters', 'animIn', 'animOut', 'keyframes', 'text', 'effects',
] as const;

/** Вынуть из клипа «стиль», который можно наложить на другой клип */
export function extractPreset(c: Clip): Partial<Clip> {
  const d = makeClip(c.type);
  const out: Record<string, unknown> = {};
  for (const k of PRESET_KEYS) {
    const v = (c as unknown as Record<string, unknown>)[k];
    if (v === undefined) continue;
    if (k === 'text') {
      const { content: _c, ...style } = c.text!;
      out.text = style;
    } else if (JSON.stringify(v) !== JSON.stringify((d as unknown as Record<string, unknown>)[k])) {
      out[k] = JSON.parse(JSON.stringify(v));
    }
  }
  return out as Partial<Clip>;
}

export function applyPreset(p: Project, ids: string[], preset: Partial<Clip>): void {
  for (const id of ids) {
    const c = getClip(p, id);
    const set: Record<string, unknown> = {};
    for (const k of PRESET_KEYS) {
      const v = (preset as Record<string, unknown>)[k];
      if (v === undefined) continue;
      if (k === 'text' && c.type !== 'text') continue;
      if (k === 'effects' && c.type === 'audio') continue;
      set[k] = v;
    }
    assignProps(p, c, set);
  }
}

/** Старые названия переходов → нынешние */
const TRANSITION_ALIAS: Record<string, string> = { crossfade: 'dissolve', fade: 'dissolve', slideLeft: 'pushLeft', slideRight: 'pushRight', slideUp: 'pushUp', slideDown: 'pushDown', flash: 'dipWhite', whip: 'whipLeft' };

/**
 * Поставить переход между клипом и предыдущим клипом встык на той же дорожке.
 * Клипы остаются на местах: переход стоит по центру стыка и занимает по половине длительности с каждой стороны.
 */
export function setTransition(p: Project, id: string, type = 'dissolve', duration = 0.5): { duration: number; prevId: string } {
  const b = getClip(p, id);
  if (!isVisual(b)) throw new Error(tx('переходы ставятся между видимыми клипами'));
  const kind = TRANSITION_ALIAS[type] ?? type;
  if (!(TRANSITION_TYPES as readonly string[]).includes(kind)) throw new Error(tx('неизвестный переход "{0}". Доступны: {1}', type, TRANSITION_TYPES.join(', ')));
  const a = prevAdjacent(p, b);
  if (!a) throw new Error(tx('перед клипом {0} на той же дорожке нет клипа встык — переход ставить не между чем', id));
  const frame = 1 / p.fps;
  const d = Math.round(Math.min(Math.max(duration, 2 * frame), 5, a.duration, b.duration) * 1000) / 1000;
  b.transition = { type: kind, duration: d };
  return { duration: d, prevId: a.id };
}

/** Клип, стоящий встык сразу после данного на той же дорожке */
export function nextAdjacent(p: Project, a: Clip): Clip | undefined {
  const tol = 1.5 / p.fps;
  return p.clips.find((c) => c.id !== a.id && c.trackId === a.trackId && isVisual(c) && Math.abs(c.start - clipEnd(a)) <= tol);
}

/**
 * Настоящий переход между клипом и следующим за ним: клипы начинают перекрываться.
 * Первый продлевается за стык, второй начинается раньше и уезжает на дорожку выше, появляясь поверх первого.
 * Для этого у клипов должен быть запас исходника за краями.
 */
export function addTransition(p: Project, aId: string, type = 'crossfade', duration = 0.5): { nextId: string; duration: number } {
  const a = getClip(p, aId);
  if (!isVisual(a)) throw new Error(tx('переходы ставятся между видимыми клипами'));
  const anim = TRANSITIONS[type];
  if (!anim) throw new Error(tx('неизвестный переход "{0}". Доступны: {1}', type, Object.keys(TRANSITIONS).join(', ')));
  const b = nextAdjacent(p, a);
  if (!b) throw new Error(tx('после клипа {0} на той же дорожке нет клипа встык', aId));
  const frame = 1 / p.fps;
  const want = Math.min(Math.max(duration, 2 * frame), 5, a.duration * 0.9, b.duration * 0.9);
  const assetOf = (c: Clip) => p.assets.find((x) => x.id === c.assetId);
  const tailA = hasMedia(a) ? Math.max(0, ((assetOf(a)?.duration ?? 0) - (a.in + a.duration * a.speed)) / a.speed) : Infinity;
  const headB = hasMedia(b) ? b.in / b.speed : Infinity;
  let extA = Math.min(want / 2, tailA);
  const extB = Math.min(want - extA, headB);
  extA = Math.min(want - extB, tailA);
  const total = snapFrame(p, extA + extB);
  if (total < 2 * frame - EPS) {
    throw new Error(tx('у клипов нет запаса исходника для перехода: первый использован до самого конца, второй — с самого начала. Подрежьте край одного из них'));
  }
  const startB = snapFrame(p, b.start - extB);
  const shift = b.start - startB;
  // второй клип переезжает на дорожку прямо над первым (если она свободна) или на новую
  const idx = p.tracks.findIndex((t) => t.id === a.trackId);
  let target: string | null = null;
  const above = idx > 0 ? p.tracks[idx - 1] : undefined;
  if (above && above.kind === 'video' && !above.locked && isFree(p, above.id, startB, clipEnd(b), new Set([b.id]))) target = above.id;
  if (!target) {
    const count = p.tracks.filter((t) => t.kind === 'video').length + 1;
    const track: Track = { id: uid('t'), kind: 'video', name: `V${count}`, muted: false, hidden: false, locked: false };
    p.tracks.splice(idx, 0, track);
    target = track.id;
  }
  b.trackId = target;
  b.start = startB;
  b.in = Math.max(0, b.in - shift * (hasMedia(b) ? b.speed : 1));
  b.duration += shift;
  for (const prop of Object.keys(b.keyframes) as KfProp[]) b.keyframes[prop] = b.keyframes[prop]!.map((k) => ({ ...k, t: k.t + shift }));
  a.duration = snapFrame(p, a.start + a.duration + (total - shift)) - a.start;
  b.animIn = { type: anim, duration: total };
  a.animOut = { ...a.animOut, type: 'none' };
  if (hasMedia(a)) a.fadeOut = total;
  if (hasMedia(b)) b.fadeIn = total;
  return { nextId: b.id, duration: total };
}

export function removeTrack(p: Project, id: string): void {
  const t = getTrack(p, id);
  if (p.tracks.filter((x) => x.kind === t.kind).length <= 1) throw new Error(tx('нельзя удалить последнюю дорожку этого типа'));
  p.clips = p.clips.filter((c) => c.trackId !== t.id);
  p.tracks = p.tracks.filter((x) => x.id !== t.id);
}

export function removeAsset(p: Project, assetId: string): void {
  p.clips = p.clips.filter((c) => c.assetId !== assetId);
  p.assets = p.assets.filter((a) => a.id !== assetId);
}

// ---------- пакет операций для ИИ ----------

export interface OpResult { ok: true; id?: string; ids?: string[]; note?: string }

const idsOf = (op: Record<string, unknown>): string[] => {
  const ids = op.ids ?? op.id;
  if (Array.isArray(ids)) return ids.map(String);
  if (typeof ids === 'string') return [ids];
  throw new Error(tx('нужен id или ids'));
};

function runOp(p: Project, op: Record<string, unknown>, lib: LibItem[]): OpResult {
  switch (op.op) {
    case 'add_clip': {
      const { op: _o, ...spec } = op;
      const { clip, note } = addClip(p, spec as AddSpec);
      return { ok: true, id: clip.id, note: [tx('дорожка {0}, {1}–{2} с', getTrack(p, clip.trackId).name, round(clip.start), round(clipEnd(clip))), note].filter(Boolean).join('; ') };
    }
    case 'update_clip': {
      const set = (op.set ?? {}) as Record<string, unknown>;
      const notes = idsOf(op).map((id) => updateClip(p, id, set)).filter(Boolean);
      return { ok: true, note: notes.join('; ') || undefined };
    }
    case 'remove_clip':
      removeClips(p, idsOf(op), Boolean(op.ripple));
      return { ok: true };
    case 'split_clip': {
      const right = splitClip(p, String(op.id), num(op.at, 'at'));
      return { ok: true, id: right.id, note: tx('правая часть получила id {0}', right.id) };
    }
    case 'cut': {
      const ranges = op.ranges as [number, number][];
      if (!Array.isArray(ranges) || !ranges.every((r) => Array.isArray(r) && r.length === 2)) throw new Error(tx('ranges: массив пар [from, to]'));
      const removed = cutRanges(p, ranges, { ripple: op.ripple as boolean | undefined, trackIds: op.trackIds as string[] | undefined });
      return { ok: true, note: tx('вырезано {0} с, длительность проекта теперь {1} с', round(removed), round(projectDuration(p))) };
    }
    case 'close_gaps':
      closeGaps(p, op.trackId as string | undefined);
      return { ok: true };
    case 'add_track': {
      const kind = op.kind as TrackKind;
      if (kind !== 'video' && kind !== 'audio') throw new Error(tx('kind: "video" или "audio"'));
      const t = addTrack(p, kind, { name: op.name as string, position: op.position as 'top' | 'bottom', id: op.id as string });
      return { ok: true, id: t.id };
    }
    case 'update_track': {
      const t = getTrack(p, String(op.id));
      const set = (op.set ?? {}) as Partial<Track>;
      if (set.name !== undefined) t.name = String(set.name);
      for (const k of ['muted', 'hidden', 'locked'] as const) if (set[k] !== undefined) t[k] = Boolean(set[k]);
      return { ok: true };
    }
    case 'remove_track':
      removeTrack(p, String(op.id));
      return { ok: true };
    case 'set_project': {
      if (op.name !== undefined) p.name = String(op.name);
      if (op.width !== undefined) p.width = Math.round(clampN(num(op.width, 'width'), 16, 7680) / 2) * 2;
      if (op.height !== undefined) p.height = Math.round(clampN(num(op.height, 'height'), 16, 7680) / 2) * 2;
      if (op.fps !== undefined) p.fps = clampN(num(op.fps, 'fps'), 1, 120);
      if (op.background !== undefined) p.background = String(op.background);
      return { ok: true };
    }
    case 'add_from_library': {
      const item = lib.find((x) => x.id === op.libId || x.name === op.libId);
      if (!item) throw new Error(tx('в библиотеке нет "{0}"', op.libId));
      const start = num(op.start, 'start');
      if (item.kind === 'component') {
        const { clip } = addClip(p, {
          type: 'component',
          id: op.id as string | undefined,
          trackId: op.trackId as string | undefined,
          start,
          duration: op.duration === undefined ? item.duration ?? 4 : num(op.duration, 'duration'),
          component: { name: item.name, libId: item.id, code: item.code, params: item.params ?? [], values: op.values ?? {} },
          ...((op.set as object) ?? {}),
        });
        return { ok: true, id: clip.id };
      }
      if (item.kind === 'template') {
        const ids: string[] = [];
        for (const tc of [...(item.clips ?? [])].sort((a, b) => a.layer - b.layer)) {
          const { layer: _l, id: _id, trackId: _t, ...spec } = tc as Record<string, unknown>;
          const { clip } = addClip(p, { ...(spec as AddSpec), start: start + tc.start });
          ids.push(clip.id);
        }
        return { ok: true, ids };
      }
      throw new Error(tx('"{0}" — пресет; его накладывают операцией apply_preset', item.name));
    }
    case 'apply_preset': {
      const item = lib.find((x) => x.id === op.libId || x.name === op.libId);
      if (!item || item.kind !== 'preset' || !item.preset) throw new Error(tx('в библиотеке нет пресета "{0}"', op.libId));
      applyPreset(p, idsOf(op), item.preset);
      return { ok: true };
    }
    case 'add_effect': {
      let def: unknown = op.effect;
      if (op.libId) {
        const item = lib.find((x) => x.id === op.libId || x.name === op.libId);
        if (!item || item.kind !== 'effect' || !item.code) throw new Error(tx('в библиотеке нет эффекта "{0}"', op.libId));
        def = { name: item.name, libId: item.id, code: item.code, params: item.params ?? [], values: op.values ?? {} };
      }
      if (!def) throw new Error(tx('нужен libId или effect: {name, code, params, values}'));
      for (const id of idsOf(op)) {
        const c = getClip(p, id);
        assignProps(p, c, { effects: [...(c.effects ?? []), def] });
      }
      return { ok: true };
    }
    case 'remove_effect': {
      for (const id of idsOf(op)) {
        const c = getClip(p, id);
        const list = c.effects ?? [];
        const next = op.index !== undefined ? list.filter((_, i) => i !== Number(op.index)) : op.name ? list.filter((e) => e.name !== op.name) : [];
        if (next.length) c.effects = next;
        else delete c.effects;
      }
      return { ok: true };
    }
    case 'add_marker':
      p.markers.push({ id: uid('m'), t: Math.max(0, num(op.t, 't')), label: String(op.label ?? '') });
      return { ok: true };
    case 'set_markers': {
      if (!Array.isArray(op.times)) throw new Error(tx('times: массив секунд'));
      if (op.replace !== false) p.markers = [];
      for (const t of op.times) p.markers.push({ id: uid('m'), t: Math.max(0, num(t, 'times[]')), label: String(op.label ?? '') });
      p.markers.sort((x, y) => x.t - y.t);
      return { ok: true };
    }
    case 'clear_markers':
      p.markers = [];
      return { ok: true };
    case 'set_transition': {
      const r = setTransition(p, String(op.id), op.type === undefined ? 'dissolve' : String(op.type), op.duration === undefined ? 0.5 : num(op.duration, 'duration'));
      return { ok: true, id: String(op.id), note: tx('переход {0} с между {1} и {2}', r.duration, r.prevId, String(op.id)) };
    }
    case 'remove_transition': {
      for (const id of (Array.isArray(op.ids) ? op.ids : [op.id]).map(String)) delete getClip(p, id).transition;
      return { ok: true };
    }
    case 'add_transition': {
      // прежняя форма: id — первый клип пары
      const next = nextAdjacent(p, getClip(p, String(op.id)));
      if (!next) throw new Error(tx('после клипа {0} на той же дорожке нет клипа встык', String(op.id)));
      const r = setTransition(p, next.id, op.type === undefined ? 'dissolve' : String(op.type), op.duration === undefined ? 0.5 : num(op.duration, 'duration'));
      return { ok: true, id: next.id, note: tx('переход {0} с между {1} и {2}', r.duration, r.prevId, next.id) };
    }
    case 'add_transition_old': {
      const r = addTransition(p, String(op.id), op.type === undefined ? 'crossfade' : String(op.type), op.duration === undefined ? 0.5 : num(op.duration, 'duration'));
      return { ok: true, id: r.nextId, note: tx('переход {0} с; следующий клип {1} теперь на дорожке {2}', round(r.duration), r.nextId, getTrack(p, getClip(p, r.nextId).trackId).name) };
    }
    default:
      throw new Error(tx('неизвестная операция "{0}"', op.op));
  }
}

/** Применить пакет операций целиком или не применить ничего */
export function applyOps(project: Project, ops: unknown, lib: LibItem[] = []): { project: Project; results: OpResult[] } {
  if (!Array.isArray(ops)) throw new Error(tx('ops должно быть массивом операций'));
  const results: OpResult[] = [];
  const next = produce(project, (draft) => {
    ops.forEach((op, i) => {
      try {
        results.push(runOp(draft as Project, op as Record<string, unknown>, lib));
      } catch (e) {
        throw new Error(tx('операция #{0} ({1}): {2}. Ни одна операция пакета не применена.', i, (op as { op?: string })?.op ?? '?', (e as Error).message));
      }
    });
  });
  return { project: next, results };
}

// ---------- краткое описание проекта для ИИ ----------

function compactClip(p: Project, c: Clip): Record<string, unknown> {
  const d = makeClip(c.type);
  const o: Record<string, unknown> = {
    id: c.id,
    type: c.type,
    track: p.tracks.find((t) => t.id === c.trackId)?.name ?? c.trackId,
    start: round(c.start),
    dur: round(c.duration),
  };
  if (c.assetId) o.asset = c.assetId;
  if (hasMedia(c)) o.in = round(c.in);
  if (c.type === 'text') o.text = c.text?.content;
  if (c.type === 'component') o.component = c.component?.name;
  for (const k of ['speed', 'volume', 'muted', 'fadeIn', 'fadeOut', 'x', 'y', 'scale', 'rotation', 'opacity', 'fit', 'flipH', 'flipV', 'blend'] as const) {
    if (c[k] !== d[k]) o[k] = typeof c[k] === 'number' ? round(c[k] as number) : c[k];
  }
  if (c.animIn.type !== 'none') o.animIn = c.animIn;
  if (c.animOut.type !== 'none') o.animOut = c.animOut;
  const f: Record<string, number> = {};
  for (const k of Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]) if (c.filters[k] !== DEFAULT_FILTERS[k]) f[k] = c.filters[k];
  if (Object.keys(f).length) o.filters = f;
  if (c.crop.l || c.crop.t || c.crop.r || c.crop.b) o.crop = c.crop;
  if (Object.keys(c.keyframes).length) o.keyframes = c.keyframes;
  if (c.effects?.length) o.effects = c.effects.map((e) => e.name);
  if (c.transition) o.transition = c.transition;
  return o;
}

export function describeProject(p: Project, detail: 'brief' | 'full' = 'brief'): Record<string, unknown> {
  const clips = [...p.clips].sort((a, b) => a.start - b.start);
  return {
    name: p.name,
    width: p.width,
    height: p.height,
    fps: p.fps,
    background: p.background,
    duration: round(projectDuration(p)),
    assets: p.assets.map((a) => ({
      id: a.id, name: a.name, kind: a.kind,
      ...(a.duration ? { dur: round(a.duration) } : {}),
      ...(a.kind !== 'audio' ? { w: a.width, h: a.height } : {}),
      ...(a.kind === 'video' ? { audio: a.hasAudio } : {}),
    })),
    tracks_top_to_bottom: p.tracks.map((t) => ({
      id: t.id, name: t.name, kind: t.kind,
      ...(t.muted ? { muted: true } : {}), ...(t.hidden ? { hidden: true } : {}), ...(t.locked ? { locked: true } : {}),
    })),
    ...(p.markers.length ? { markers: p.markers.slice(0, 400).map((m) => round(m.t)) } : {}),
    clips: clips.map((c) => {
      const o = compactClip(p, c);
      if (detail === 'full') {
        if (c.text) o.textStyle = c.text;
        if (c.component) o.componentDef = c.component;
        if (c.effects?.length) o.effectDefs = c.effects;
      }
      return o;
    }),
  };
}
