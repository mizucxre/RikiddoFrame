// Вторая волна возможностей: слова-паразиты, очистка голоса, автокадр, шортсы, дубляж,
// генерация картинок, память о стиле, варианты монтажа. Ими пользуются и кнопки, и AI.
import { produce } from 'immer';
import { api } from './api';
import { getState, useStore, type Variant } from './state/store';
import { addClip, addTrack, clipEnd, cutRanges, projectDuration, snapFrame, splitClip, uid } from './state/ops';
import { refreshProjects, registerAsset, speakText } from './actions';
import { captionSpecsAuto, isAudible, speechClipsOf, transcribeAsset, withJob, wordsOfClip, type SttOptions, type TimedWord } from './features';
import type { Asset, Clip, Keyframe, Project } from './types';
import { tx } from './i18n';

const round = (n: number) => Math.round(n * 1000) / 1000;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const assetOf = (p: Project, c: Clip): Asset | undefined => p.assets.find((a) => a.id === c.assetId);

// ---------- слова-паразиты ----------

export const DEFAULT_FILLERS = ['э', 'эм', 'ну', 'типа', 'короче', 'как бы', 'это самое', 'так сказать', 'в общем', 'um', 'uh', 'erm', 'you know', 'i mean'];
/** Мычание и «э-э-э» любой длины — паразит всегда, даже если его нет в списке */
const HESITATION = /^(э+м*|м{2,}|u+h+m*|u+m+|e+r+m+|h+m+)$/;
const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Найти слова-паразиты в словах клипа. Время — от начала клипа. */
export function findFillers(words: TimedWord[], list: string[]): { from: number; to: number; text: string }[] {
  const tokens = words.map((w) => norm(w[2]));
  const patterns = list
    .map((s) => s.trim().split(/\s+/).map(norm).filter(Boolean))
    .filter((a) => a.length)
    .sort((a, b) => b.length - a.length);
  const out: { from: number; to: number; text: string }[] = [];
  for (let i = 0; i < words.length; i++) {
    let len = patterns.find((pt) => pt.every((tok, j) => tokens[i + j] === tok))?.length ?? 0;
    if (!len && HESITATION.test(tokens[i])) len = 1;
    if (!len) continue;
    let to = words[i + len - 1][1];
    const next = words[i + len];
    // после паразита часто висит пауза — забираем и её, оставив короткий вдох
    if (next && next[0] - to > 0.25) to = next[0] - 0.1;
    out.push({ from: words[i][0], to, text: words.slice(i, i + len).map((w) => w[2]).join(' ') });
    i += len - 1;
  }
  return out;
}

/** Вырезать слова-паразиты из речи: остальное смыкается. Длинные музыкальные подложки не режутся. */
export async function removeFillers(opts: { clipIds?: string[]; words?: string[] } & SttOptions = {}): Promise<{ removed: string[]; seconds: number }> {
  const st = getState();
  const p = st.project;
  const clips = speechClipsOf(p, opts.clipIds?.length ? opts.clipIds : st.selection);
  if (!clips.length) throw new Error(tx('нет клипов с речью: выделите видео или запись голоса'));
  const list = opts.words?.length ? opts.words : DEFAULT_FILLERS;
  const ranges: [number, number][] = [];
  const removed: string[] = [];
  for (const c of clips) {
    const a = assetOf(p, c)!;
    const r = await transcribeAsset(a.id, a.name, opts);
    for (const f of findFillers(wordsOfClip(c, r.words), list)) {
      const from = c.start + f.from, to = Math.min(clipEnd(c), c.start + f.to);
      if (to - from < 0.05) continue;
      ranges.push([from, to]);
      removed.push(f.text);
    }
  }
  if (!ranges.length) return { removed: [], seconds: 0 };
  const targets = new Set(clips.map((c) => c.id));
  // музыка (длинный звук, который не речь) остаётся целой: кусочки из неё не вырезаем
  const music = new Set(p.clips.filter((c) => c.type === 'audio' && !targets.has(c.id) && c.duration >= 15 && assetOf(p, c)?.source !== 'tts').map((c) => c.trackId));
  const trackIds = p.tracks.filter((t) => !music.has(t.id)).map((t) => t.id);
  let seconds = 0;
  getState().commit((d) => {
    seconds = cutRanges(d, ranges, { ripple: true, trackIds });
  });
  return { removed, seconds: round(seconds) };
}

// ---------- очистка голоса ----------

export type CleanStrength = 'light' | 'medium' | 'strong';

/** Убрать шум и гул: исходники выбранных клипов заменяются копиями с чистым звуком (во всех клипах этих исходников) */
export async function cleanVoice(opts: { clipIds?: string[]; strength?: CleanStrength } = {}): Promise<{ clips: number; files: number; noise: number | null }> {
  const st = getState();
  const p = st.project;
  const wanted = opts.clipIds?.length ? opts.clipIds : st.selection;
  let picked = p.clips.filter((c) => wanted.includes(c.id) && isAudible(p, c));
  if (!picked.length) picked = speechClipsOf(p, []);
  if (!picked.length) throw new Error(tx('нет клипов со звуком'));
  const swap = new Map<string, Asset>();
  /** Самый сильный шум среди обработанных файлов, дБ (null — шума не нашлось) */
  let loudest: number | null = null;
  for (const id of new Set(picked.map((c) => c.assetId!))) {
    const a = p.assets.find((x) => x.id === id);
    if (!a) continue;
    const { noise, ...asset } = await withJob(tx('Чистый звук: {0}', a.name), tx('измеряю и убираю шум'), () =>
      api<Asset & { noise: number | null }>(`/api/projects/${p.id}/clean`, { body: { assetId: id, strength: opts.strength ?? 'medium' } }));
    swap.set(id, asset);
    if (noise !== null) loudest = Math.max(loudest ?? -Infinity, noise);
  }
  let clips = 0;
  getState().commit((d) => {
    for (const a of swap.values()) if (!d.assets.some((x) => x.id === a.id)) d.assets.push(a);
    for (const c of d.clips) {
      const next = c.assetId ? swap.get(c.assetId) : undefined;
      if (!next) continue;
      c.assetId = next.id;
      clips++;
    }
  });
  return { clips, files: swap.size, noise: loudest };
}

/** Одной фразой — что дала очистка (для уведомления и для AI) */
export const cleanNote = (r: { clips: number; noise: number | null }) =>
  r.noise === null || r.noise < -70
    ? tx('Шума в записи почти нет — срезан только низкий гул')
    : tx('Шум убран (был на уровне {0} дБ): клипов с чистым звуком — {1}', r.noise, r.clips);

// ---------- автокадр ----------

interface TrackData { rate: number; found: number; samples: number[][] }

export const FRAME_FORMATS: Record<string, [number, number]> = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080], '4:5': [1080, 1350] };

/** Упростить ломаную: оставить только точки, без которых линия заметно меняется */
function simplify(pts: [number, number][], eps: number): [number, number][] {
  if (pts.length <= 2) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let idx = -1, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const k = b[0] === a[0] ? 0 : (pts[i][0] - a[0]) / (b[0] - a[0]);
    const d = Math.abs(pts[i][1] - (a[1] + (b[1] - a[1]) * k));
    if (d > max) {
      max = d;
      idx = i;
    }
  }
  if (max <= eps) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
}

/**
 * Куда поставить клип, чтобы человек остался в кадре. Клип растягивается на весь кадр («заполнить»),
 * а по оси, где исходник не помещается, двигается вслед за человеком — плавно и с «мёртвой зоной»,
 * как это делает оператор: мелкие движения не дёргают кадр.
 */
function followSubject(c: Clip, a: Asset, tr: TrackData | null, W: number, H: number): { x: number; y: number; kx?: Keyframe[]; ky?: Keyframe[]; tracked: boolean } {
  const aw = (a.width || W) * (1 - c.crop.l - c.crop.r), ah = (a.height || H) * (1 - c.crop.t - c.crop.b);
  const k = Math.max(W / aw, H / ah);
  const size = { x: (aw * k * c.scale) / W, y: (ah * k * c.scale) / H }; // размер клипа в долях кадра
  const still = a.kind === 'image';
  const from = c.in, to = c.in + c.duration * c.speed;
  const pts = (tr?.samples ?? []).filter((s) => s.length > 1 && (still || (s[0] >= from - 0.6 && s[0] <= to + 0.6)));
  const out: { x: number; y: number; kx?: Keyframe[]; ky?: Keyframe[]; tracked: boolean } = { x: 0.5, y: 0.5, tracked: pts.length > 0 };
  if (!pts.length) return out;

  const axis = (ax: 'x' | 'y'): { v: number; keys?: Keyframe[] } => {
    const span = size[ax];
    if (span < 1.02) return { v: 0.5 };
    const lo = 1 - span / 2, hi = span / 2;
    const frac = (s: number[]) => {
      // точка, за которой следим: по горизонтали — центр человека, по вертикали — ближе к голове
      let f = ax === 'x' ? (s[1] - c.crop.l) / (1 - c.crop.l - c.crop.r) : (s[2] - s[4] * 0.2 - c.crop.t) / (1 - c.crop.t - c.crop.b);
      if ((ax === 'x' && c.flipH) || (ax === 'y' && c.flipV)) f = 1 - f;
      return clamp(0.5 - (f - 0.5) * span, lo, hi);
    };
    const raw = pts.map(frac);
    if (still || raw.length === 1) return { v: round(raw[0]) };
    // сглаживание: скользящее среднее примерно по секунде в обе стороны
    const n = Math.max(1, Math.round(tr!.rate));
    const smooth = raw.map((_, i) => {
      const part = raw.slice(Math.max(0, i - n), i + n + 1);
      return part.reduce((s, v) => s + v, 0) / part.length;
    });
    // «мёртвая зона»: кадр стоит, пока человек не ушёл от центра заметно
    const dead = 0.04;
    let cam = smooth[0];
    const line: [number, number][] = smooth.map((v, i) => {
      const d = v - cam;
      if (Math.abs(d) > dead) cam = clamp(cam + d - Math.sign(d) * dead * 0.4, lo, hi);
      return [clamp((pts[i][0] - c.in) / c.speed, 0, c.duration), cam];
    });
    const values = line.map((q) => q[1]);
    if (Math.max(...values) - Math.min(...values) < 0.012) return { v: round(values.reduce((s, v) => s + v, 0) / values.length) };
    const keep = simplify([[0, line[0][1]], ...line, [c.duration, line[line.length - 1][1]]], 0.004);
    const keys: Keyframe[] = [];
    for (const [t, v] of keep) {
      const last = keys[keys.length - 1];
      if (last && t - last.t < 0.02) last.v = round(v);
      // между ключами — равномерно: линия уже сглажена, а «замедления» увели бы кадр от человека на длинных проездах
      else keys.push({ t: round(t), v: round(v), ease: 'linear' });
    }
    return { v: round(values[0]), keys };
  };
  const x = axis('x'), y = axis('y');
  return { x: x.v, y: y.v, kx: x.keys, ky: y.keys, tracked: true };
}

/** Клипы, занимающие весь кадр: их и нужно перекадрировать при смене формата (картинки в углу не трогаем) */
const fullFrame = (p: Project, c: Clip) => (c.type === 'video' || c.type === 'image') && c.scale >= 0.99 && !p.tracks.find((t) => t.id === c.trackId)?.hidden;

/** Чистая версия автокадра: возвращает новый проект. pid — проект, в котором лежат медиафайлы. */
async function reframed(p: Project, pid: string, clipIds: string[] | null, format: [number, number] | null): Promise<{ project: Project; clips: number; tracked: number }> {
  const W = format?.[0] ?? p.width, H = format?.[1] ?? p.height;
  const targets = p.clips.filter((c) => (clipIds ? clipIds.includes(c.id) && (c.type === 'video' || c.type === 'image') : fullFrame(p, c)));
  const tracks = new Map<string, TrackData | null>();
  for (const c of targets) {
    const a = assetOf(p, c);
    if (!a || tracks.has(a.id)) continue;
    const aw = a.width * (1 - c.crop.l - c.crop.r), ah = a.height * (1 - c.crop.t - c.crop.b);
    // следить нужно только там, где исходник не помещается в кадр целиком
    const needs = aw > 0 && ah > 0 && Math.abs(aw / ah - W / H) > 0.03;
    tracks.set(
      a.id,
      needs ? await withJob(tx('Автокадр: {0}', a.name), tx('ищу человека в кадре'), () => api<TrackData>(`/api/projects/${pid}/track`, { body: { assetId: a.id } }), `track:${a.id}`).catch(() => null) : null,
    );
  }
  let tracked = 0;
  const project = produce(p, (d) => {
    d.width = W;
    d.height = H;
    for (const t of targets) {
      const c = d.clips.find((x) => x.id === t.id);
      const a = c && d.assets.find((x) => x.id === c.assetId);
      if (!c || !a) continue;
      const f = followSubject(c, a, tracks.get(a.id) ?? null, W, H);
      c.fit = 'cover';
      c.x = f.x;
      c.y = f.y;
      delete c.keyframes.x;
      delete c.keyframes.y;
      if (f.kx) c.keyframes.x = f.kx;
      if (f.ky) c.keyframes.y = f.ky;
      if (f.tracked) tracked++;
    }
  });
  return { project, clips: targets.length, tracked };
}

/** Перевести ролик в другой формат так, чтобы человек остался в кадре. Без format — подогнать под текущий кадр. */
export async function autoReframe(opts: { clipIds?: string[]; format?: string } = {}): Promise<{ clips: number; tracked: number; width: number; height: number }> {
  const st = getState();
  const format = opts.format ? FRAME_FORMATS[opts.format] : null;
  if (opts.format && !format) throw new Error(tx('формат: {0}', Object.keys(FRAME_FORMATS).join(', ')));
  const before = st.project;
  const r = await reframed(before, before.id, opts.clipIds?.length ? opts.clipIds : null, format);
  if (!r.clips && !format) throw new Error(tx('нет видео или картинок во весь кадр — перекадрировать нечего'));
  // пока шёл поиск человека, проект могли поправить — накладываем результат на свежее состояние
  getState().commit((d) => {
    d.width = r.project.width;
    d.height = r.project.height;
    for (const n of r.project.clips) {
      const c = d.clips.find((x) => x.id === n.id);
      const old = before.clips.find((x) => x.id === n.id);
      if (!c || n === old) continue;
      c.fit = n.fit;
      c.x = n.x;
      c.y = n.y;
      delete c.keyframes.x;
      delete c.keyframes.y;
      if (n.keyframes.x) c.keyframes.x = n.keyframes.x;
      if (n.keyframes.y) c.keyframes.y = n.keyframes.y;
    }
  });
  return { clips: r.clips, tracked: r.tracked, width: r.project.width, height: r.project.height };
}

// ---------- шортсы ----------

export interface ShortSpec { from: number; to: number; title?: string }
export interface MadeProject { id: string; name: string; duration: number }

/**
 * Нарезать ролик на короткие вертикальные: каждый отрезок становится отдельным проектом
 * (исходный не меняется) — с автокадром и субтитрами по речи.
 */
export async function makeShorts(segments: ShortSpec[], opts: { vertical?: boolean; captions?: boolean } & SttOptions = {}): Promise<MadeProject[]> {
  const p = getState().project;
  const total = projectDuration(p);
  const list = segments
    .map((s) => ({ from: clamp(Number(s.from) || 0, 0, total), to: clamp(Number(s.to) || 0, 0, total), title: String(s.title ?? '').trim() }))
    .filter((s) => s.to - s.from >= 1)
    .slice(0, 12);
  if (!list.length) throw new Error(tx('нет отрезков длиннее секунды: segments — [{from, to, title}] во времени таймлайна'));
  const lib = getState().library;
  const made: MadeProject[] = [];
  for (const [i, seg] of list.entries()) {
    const title = seg.title || tx('Шортс {0}', i + 1);
    let sp = produce(p, (d) => {
      const locks = d.tracks.map((t) => t.locked);
      d.tracks.forEach((t) => (t.locked = false));
      const cuts: [number, number][] = [];
      if (total - seg.to > 0.02) cuts.push([seg.to, total + 1]);
      if (seg.from > 0.02) cuts.push([0, seg.from]);
      cutRanges(d, cuts, { ripple: true });
      d.tracks.forEach((t, j) => (t.locked = locks[j]));
      d.id = uid('p');
      d.name = `${p.name} — ${title}`.slice(0, 80);
      d.markers = [];
      const used = new Set(d.clips.map((c) => c.assetId));
      d.assets = d.assets.filter((a) => used.has(a.id));
      // пустые дорожки в шортс не тащим (но по одной видео- и аудиодорожке остаётся всегда)
      const busy = new Set(d.clips.map((c) => c.trackId));
      d.tracks = d.tracks.filter((t, j) => busy.has(t.id) || !d.tracks.some((o, k) => o.kind === t.kind && (busy.has(o.id) || k < j)));
    });
    if (!sp.clips.length) continue;
    if (opts.vertical !== false) sp = (await reframed(sp, p.id, null, FRAME_FORMATS['9:16'])).project;
    const hasCaptions = sp.clips.some((c) => c.component?.values?.words);
    if (opts.captions !== false && !hasCaptions) {
      const specs = await captionSpecsAuto(sp, [], lib, opts, p.id).catch(() => []);
      sp = produce(sp, (d) => {
        for (const s of specs) addClip(d, s.spec);
      });
    }
    await api(`/api/projects/${p.id}/derive`, { body: sp });
    made.push({ id: sp.id, name: sp.name, duration: round(projectDuration(sp)) });
  }
  if (!made.length) throw new Error(tx('в указанных отрезках нет клипов'));
  await refreshProjects();
  return made;
}

// ---------- дубляж ----------

/**
 * Озвучить переведённые фразы и поставить их на отдельную дорожку точно по времени оригинала.
 * Если перевод длиннее оригинальной фразы — запись ускоряется (до 1.5×), чтобы не наехать на следующую.
 */
export async function dubPhrases(opts: { phrases: TimedWord[]; voice?: string; speed?: number; original?: number; originalIds?: string[] }): Promise<{ clips: number; sped: number; cut: string[] }> {
  const phrases = [...(opts.phrases ?? [])]
    .filter((x) => Array.isArray(x) && String(x[2] ?? '').trim() && Number.isFinite(Number(x[0])))
    .map((x) => [Number(x[0]), Number(x[1]), String(x[2]).trim()] as TimedWord)
    .sort((a, b) => a[0] - b[0])
    .slice(0, 240);
  if (!phrases.length) throw new Error(tx('нужны phrases: [[начало, конец, "текст"], ...] во времени таймлайна'));
  const voiced: { t: number; slot: number; asset: Asset; text: string }[] = [];
  for (const [i, ph] of phrases.entries()) {
    const asset = await speakText({ text: ph[2], voice: opts.voice, speed: opts.speed, allowDownload: true, name: tx('Дубляж {0} — {1}', i + 1, ph[2].slice(0, 28)) });
    const next = phrases[i + 1];
    voiced.push({ t: Math.max(0, ph[0]), slot: next ? Math.max(0.3, next[0] - ph[0] - 0.04) : Infinity, asset, text: ph[2] });
  }
  const original = opts.original === undefined ? 0.12 : clamp(Number(opts.original) || 0, 0, 1);
  let sped = 0;
  const cut: string[] = [];
  getState().commit((d) => {
    const track = addTrack(d, 'audio', { name: tx('Дубляж'), position: 'bottom' });
    const dubbed = new Set<string>();
    for (const v of voiced) {
      const speed = v.asset.duration > v.slot ? Math.min(1.5, v.asset.duration / v.slot) : 1;
      if (speed > 1.01) sped++;
      const natural = v.asset.duration / speed;
      if (natural > v.slot + 0.02) cut.push(v.text);
      dubbed.add(addClip(d, { type: 'audio', assetId: v.asset.id, start: v.t, trackId: track.id, speed, duration: Math.min(natural, v.slot) }).clip.id);
    }
    // оригинальная речь уходит на задний план (музыку и сам дубляж не трогаем)
    const span: [number, number] = [voiced[0].t, Math.max(...voiced.map((v) => v.t + v.asset.duration))];
    // какие клипы — оригинальная речь: названные явно, иначе программа определяет сама
    const voices = opts.originalIds?.length ? d.clips.filter((c) => opts.originalIds!.includes(c.id)) : speechClipsOf(d, []);
    for (const c of voices) {
      if (dubbed.has(c.id) || clipEnd(c) <= span[0] || c.start >= span[1]) continue;
      const live = d.clips.find((x) => x.id === c.id);
      if (!live) continue;
      if (original <= 0) live.muted = true;
      else {
        live.volume = round(live.volume * original);
        if (live.keyframes.volume) live.keyframes.volume = live.keyframes.volume.map((kf) => ({ ...kf, v: round(kf.v * original) }));
      }
    }
  });
  return { clips: voiced.length, sped, cut };
}

// ---------- генерация картинок ----------

export type ImageAspect = 'portrait' | 'landscape' | 'square';
export const projectAspect = (p: Project): ImageAspect => (p.height > p.width * 1.1 ? 'portrait' : p.width > p.height * 1.1 ? 'landscape' : 'square');

/** Нарисовать картинку по описанию: попадает в медиа, а со start — сразу на таймлайн во весь кадр */
export async function generateImage(opts: { prompt: string; aspect?: ImageAspect; name?: string; start?: number | null; duration?: number }): Promise<Asset> {
  const p = getState().project;
  const text = opts.prompt.trim();
  if (!text) throw new Error(tx('опишите, что нарисовать'));
  const asset = await withJob(tx('Картинка: {0}', text.slice(0, 30)), tx('рисую картинку — это около минуты'), () =>
    api<Asset>(`/api/projects/${p.id}/image`, { body: { prompt: text, aspect: opts.aspect ?? projectAspect(p), name: opts.name } }));
  registerAsset(asset);
  if (opts.start !== undefined && opts.start !== null) {
    getState().commit((d) => void addClip(d, { type: 'image', assetId: asset.id, start: Math.max(0, Number(opts.start) || 0), duration: Math.max(0.2, Number(opts.duration) || 4), fit: 'cover' }));
  }
  return asset;
}

// ---------- память о стиле ----------

export const loadStyle = () => api<{ notes: string }>('/api/style').then((r) => r.notes);
export const saveStyle = (notes: string) => api<{ notes: string }>('/api/style', { body: { notes } }).then((r) => r.notes);

const top = (values: (string | number | undefined)[], n = 2): string[] => {
  const counts = new Map<string, number>();
  for (const v of values) if (v !== undefined && v !== '') counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
};
const median = (list: number[]) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : 0);

/** Описать оформление проекта словами — заготовка для заметок о стиле */
export function describeStyle(p: Project): string {
  const lines: string[] = [];
  const shape = p.height > p.width ? tx('вертикальный') : p.width > p.height ? tx('горизонтальный') : tx('квадратный');
  lines.push(tx('Формат: {0} {1}×{2}, {3} к/с.', shape, p.width, p.height, p.fps));

  const texts = p.clips.filter((c) => c.text);
  if (texts.length) {
    const t = texts.map((c) => c.text!);
    const parts = [tx('шрифт {0}', top(t.map((x) => x.font)).join(' / ')), tx('жирность {0}', top(t.map((x) => x.weight), 1)[0]), tx('цвет {0}', top(t.map((x) => x.color)).join(' / '))];
    const stroked = t.filter((x) => x.strokeWidth > 0);
    if (stroked.length * 2 >= t.length) parts.push(tx('обводка {0} {1} px', top(stroked.map((x) => x.stroke), 1)[0], median(stroked.map((x) => x.strokeWidth))));
    if (t.filter((x) => x.bg).length * 2 >= t.length) parts.push(tx('на плашке {0}', top(t.map((x) => x.bg), 1)[0]));
    if (t.filter((x) => x.upper).length * 2 >= t.length) parts.push(tx('заглавными'));
    parts.push(tx('размер около {0}% кадра', Math.round((median(texts.map((c) => c.text!.size * c.scale)) / Math.min(p.width, p.height)) * 100)));
    const anims = top(texts.map((c) => (c.animIn.type === 'none' ? undefined : c.animIn.type)));
    if (anims.length) parts.push(tx('появление {0}', anims.join(' / ')));
    lines.push(tx('Текст: {0}.', parts.join(', ')));
  }

  const caps = p.clips.filter((c) => c.component?.values?.words);
  if (caps.length) {
    const v = caps[0].component!.values;
    const defs = Object.fromEntries(caps[0].component!.params.map((d) => [d.key, d.default]));
    const get = (k: string) => v[k] ?? defs[k];
    const parts = [tx('по {0} слова в строке', get('perLine') ?? '?'), tx('цвет {0}', get('color')), tx('подсветка слова {0}', get('highlight'))];
    if (get('upper')) parts.push(tx('заглавными'));
    if (get('y') !== undefined) parts.push(tx('по высоте {0}', get('y')));
    lines.push(tx('Субтитры по речи: {0}.', parts.join(', ')));
  }

  const main = [...p.tracks].reverse().find((t) => t.kind === 'video');
  const cuts = p.clips.filter((c) => c.trackId === main?.id && (c.type === 'video' || c.type === 'image'));
  if (cuts.length >= 3) lines.push(tx('Темп: кусок между склейками обычно {0} с.', Math.round(median(cuts.map((c) => c.duration)) * 10) / 10));

  const visual = p.clips.filter((c) => c.type === 'video' || c.type === 'image');
  const ins = top(visual.map((c) => (c.animIn.type === 'none' ? undefined : c.animIn.type)));
  const fx = top(p.clips.flatMap((c) => (c.effects ?? []).map((e) => e.name)), 4);
  const elems = top(p.clips.filter((c) => c.component && !c.component.values?.words).map((c) => c.component!.name), 5);
  if (ins.length) lines.push(tx('Появление кадров: {0}.', ins.join(' / ')));
  if (fx.length) lines.push(tx('Эффекты: {0}.', fx.join(', ')));
  if (elems.length) lines.push(tx('Элементы из библиотеки: {0}.', elems.join(', ')));

  const music = p.clips.filter((c) => c.type === 'audio' && c.duration >= 15 && assetOf(p, c)?.source !== 'tts');
  if (music.length) lines.push(tx('Музыка: громкость {0}{1}.', median(music.map((c) => c.volume)), music.some((c) => c.keyframes.volume?.length) ? tx(', приглушается под голос') : ''));
  if (p.background.toLowerCase() !== '#000000') lines.push(tx('Фон кадра: {0}.', p.background));
  return lines.join('\n');
}

// ---------- варианты монтажа ----------

/** Запомнить текущее состояние проекта как вариант и вернуть проект к исходному — для следующего варианта */
export function saveVariant(base: Project, turn: string, name: string, note: string): number {
  const st = getState();
  if (st.project === base) throw new Error(tx('проект не отличается от исходного — сначала внеси правки этого варианта, потом сохраняй его'));
  const cur = st.variants && st.variants.turn === turn ? st.variants : { turn, base, items: [] as Variant[], active: null as string | null };
  const items = [...cur.items, { id: uid('v'), name: name.slice(0, 40) || tx('Вариант {0}', cur.items.length + 1), note: note.slice(0, 200), project: st.project }];
  useStore.setState({ variants: { ...cur, items, active: 'base' } });
  st.replace(base);
  return items.length;
}

/** Показать вариант (или исходное состояние) — обычный шаг истории, отменяется через Ctrl+Z */
export function applyVariant(id: string) {
  const st = getState();
  const v = st.variants;
  if (!v) return;
  const next = id === 'base' ? v.base : v.items.find((x) => x.id === id)?.project;
  if (!next) return;
  st.replace(next);
  useStore.setState({ variants: { ...v, active: id } });
}

export function clearVariants() {
  useStore.setState({ variants: null });
}

// ---------- звуковые эффекты ----------

export const SFX_KINDS: { id: string; title: string }[] = [
  { id: 'whoosh', title: tx('Вжух') }, { id: 'swish', title: tx('Свист') }, { id: 'impact', title: tx('Удар') }, { id: 'riser', title: tx('Нарастание') },
  { id: 'pop', title: tx('Хлопок') }, { id: 'click', title: tx('Щелчок') }, { id: 'ding', title: tx('Дзынь') }, { id: 'glitch', title: tx('Глитч') },
];

/** Звуковой эффект: создаётся на месте и встаёт на аудиодорожку (без start — в медиа) */
export async function addSfx(kind: string, opts: { start?: number | null; volume?: number } = {}): Promise<Asset> {
  const p = getState().project;
  const asset = await api<Asset>(`/api/projects/${p.id}/sfx`, { body: { kind } });
  registerAsset(asset);
  if (opts.start !== undefined && opts.start !== null) {
    getState().commit((d) => void addClip(d, { type: 'audio', assetId: asset.id, start: Math.max(0, Number(opts.start) || 0), volume: clamp(opts.volume ?? 0.8, 0, 2) }));
  }
  return asset;
}

// ---------- работа с видеоклипом ----------

/** Отделить звук: у видеоклипа звук выключается, а на аудиодорожке появляется его копия — для J- и L-склеек */
export function detachAudio(clipIds?: string[]): { ids: string[] } {
  const st = getState();
  const p = st.project;
  const wanted = clipIds?.length ? clipIds : st.selection;
  const clips = p.clips.filter((c) => wanted.includes(c.id) && c.type === 'video' && !c.muted && assetOf(p, c)?.hasAudio);
  if (!clips.length) throw new Error(tx('выделите видеоклип со звуком'));
  const ids: string[] = [];
  st.commit((d) => {
    for (const c of clips) {
      const live = d.clips.find((x) => x.id === c.id);
      if (!live) continue;
      const { clip } = addClip(d, { type: 'audio', assetId: live.assetId, start: live.start, in: live.in, duration: live.duration, speed: live.speed, volume: live.volume, fadeIn: live.fadeIn, fadeOut: live.fadeOut });
      if (live.keyframes.volume) clip.keyframes.volume = live.keyframes.volume;
      live.muted = true;
      ids.push(clip.id);
    }
  });
  return { ids };
}

/** Разрезать клип по сменам сцен (планов) */
export async function splitByScenes(clipId: string, opts: { threshold?: number } = {}): Promise<{ cuts: number[] }> {
  const p = getState().project;
  const c = p.clips.find((x) => x.id === clipId);
  const a = c && assetOf(p, c);
  if (!c || !a || c.type !== 'video') throw new Error(tx('выделите видеоклип'));
  const r = await withJob(tx('Сцены: {0}', a.name), tx('ищу смены сцен'), () => api<{ times: number[] }>(`/api/projects/${p.id}/scenes`, { body: { assetId: a.id, threshold: opts.threshold } }));
  const frame = 1 / p.fps;
  const cuts = r.times.map((s) => c.start + (s - c.in) / c.speed).filter((t) => t > c.start + 2 * frame && t < clipEnd(c) - 2 * frame).map(round);
  if (!cuts.length) return { cuts: [] };
  getState().commit((d) => {
    let id = c.id;
    for (const t of cuts) {
      const live = d.clips.find((x) => x.id === id);
      if (!live || t <= live.start + frame || t >= clipEnd(live) - frame) continue;
      id = splitClip(d, id, t).id;
    }
  });
  return { cuts };
}

/** Стоп-кадр: кадр под плейхедом замирает на duration секунд, остальное на дорожке сдвигается */
export async function freezeFrame(opts: { clipId?: string; at?: number; duration?: number } = {}): Promise<{ id: string; duration: number }> {
  const st = getState();
  const p = st.project;
  const at = snapFrame(p, opts.at ?? st.time);
  const dur = clamp(opts.duration ?? 2, 0.1, 60);
  const inside = (c: Clip) => c.type === 'video' && at >= c.start && at < clipEnd(c);
  const c = (opts.clipId ? p.clips.find((x) => x.id === opts.clipId) : undefined) ?? p.clips.find((x) => st.selection.includes(x.id) && inside(x)) ?? p.clips.find(inside);
  const a = c && assetOf(p, c);
  if (!c || !a || !inside(c)) throw new Error(tx('поставьте плейхед на видеоклип'));
  const still = await withJob(tx('Стоп-кадр'), tx('сохраняю кадр'), () => api<Asset>(`/api/projects/${p.id}/frame`, { body: { assetId: a.id, time: c.in + (at - c.start) * c.speed } }));
  let id = '';
  getState().commit((d) => {
    if (!d.assets.some((x) => x.id === still.id)) d.assets.push(still);
    const live = d.clips.find((x) => x.id === c.id);
    if (!live) return;
    const frame = 1 / d.fps;
    if (at > live.start + frame && at < clipEnd(live) - frame) splitClip(d, live.id, at);
    const insertAt = at > live.start + frame ? at : live.start;
    for (const o of d.clips) if (o.trackId === live.trackId && o.start >= insertAt - 1e-4) o.start += dur;
    const img = addClip(d, { type: 'image', assetId: still.id, start: insertAt, duration: dur, trackId: live.trackId, x: live.x, y: live.y, scale: live.scale, rotation: live.rotation, fit: live.fit, flipH: live.flipH, flipV: live.flipV, crop: { ...live.crop }, filters: { ...live.filters } }).clip;
    id = img.id;
  });
  return { id, duration: dur };
}
