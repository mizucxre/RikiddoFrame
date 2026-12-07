// Возможности «поверх» базового монтажа: субтитры по речи, работа с громкостью, ритм, обложка, стоки.
// Ими одинаково пользуются кнопки интерфейса и инструменты AI.
import { api, socket } from './api';
import { getState, useStore } from './state/store';
import { addClip, clipEnd, snapFrame, uid, type AddSpec } from './state/ops';
import { importFromUrl } from './actions';
import { ExactRenderer } from './engine/exact';
import type { Asset, Clip, LibItem, Project } from './types';
import { td, tx } from './i18n';

const round = (n: number) => Math.round(n * 1000) / 1000;
let jobSeq = 500000;

/** Показать занятость в списке задач панели «Медиа», пока идёт долгая операция */
export async function withJob<T>(name: string, note: string, fn: () => Promise<T>, key?: string): Promise<T> {
  const id = jobSeq++;
  useStore.setState({ imports: [...getState().imports, { id, name, progress: 1, note, key }] });
  try {
    return await fn();
  } finally {
    useStore.setState({ imports: getState().imports.filter((j) => j.id !== id) });
  }
}

/** Сервер присылает пояснения к долгим задачам (например, «скачиваю модель: 40%») */
export function initFeatures() {
  socket.on((msg) => {
    if (msg.type !== 'note') return;
    const jobs = getState().imports;
    if (jobs.some((j) => j.key === msg.key)) useStore.setState({ imports: jobs.map((j) => (j.key === msg.key ? { ...j, note: td(String(msg.text)) } : j)) });
  });
}

const assetOf = (p: Project, c: Clip): Asset | undefined => p.assets.find((a) => a.id === c.assetId);
/** Клип, в котором есть звук и он не выключен */
export const isAudible = (p: Project, c: Clip) =>
  !c.muted && (c.type === 'audio' || (c.type === 'video' && Boolean(assetOf(p, c)?.hasAudio))) && !p.tracks.find((t) => t.id === c.trackId)?.muted;

// ---------- речь ----------

export interface Word { w: string; t0: number; t1: number }
export type TimedWord = [number, number, string];
export interface SttOptions { language?: string; quality?: string }

/** pid — проект, в котором лежит файл (по умолчанию открытый) */
export function transcribeAsset(assetId: string, name: string, opts: SttOptions = {}, pid = getState().project.id) {
  return withJob(tx('Речь: {0}', name), tx('распознаю речь'), () =>
    api<{ language: string; words: Word[]; text: string }>(`/api/projects/${pid}/transcribe`, { body: { assetId, language: opts.language, quality: opts.quality } }), `stt:${assetId}`);
}

/** Слова исходника → слова клипа, во времени от начала клипа */
export function wordsOfClip(c: Clip, words: Word[]): TimedWord[] {
  const out: TimedWord[] = [];
  for (const w of words) {
    const a = (w.t0 - c.in) / c.speed, b = (w.t1 - c.in) / c.speed;
    if ((a + b) / 2 < 0 || (a + b) / 2 > c.duration) continue;
    out.push([round(Math.max(0, a)), round(Math.min(c.duration, Math.max(b, a + 0.04))), w.w]);
  }
  return out;
}

/** Склеить слова во фразы: по паузам и концам предложений */
export function phrasesOf(words: TimedWord[], maxWords = 14, gap = 0.45): TimedWord[] {
  const out: TimedWord[] = [];
  let cur: TimedWord[] = [];
  const flush = () => {
    if (cur.length) out.push([cur[0][0], cur[cur.length - 1][1], cur.map((w) => w[2]).join(' ')]);
    cur = [];
  };
  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev && (cur.length >= maxWords || w[0] - prev[1] > gap || /[.!?…]$/.test(prev[2]))) flush();
    cur.push(w);
  }
  flush();
  return out;
}

/** Какие клипы расшифровывать: указанные, иначе выделенные со звуком, иначе все со звуком на нижней видеодорожке */
export function speechClipsOf(p: Project, wanted: string[]): Clip[] {
  const picked = p.clips.filter((c) => wanted.includes(c.id) && isAudible(p, c));
  if (picked.length) return picked.sort((a, b) => a.start - b.start);
  const main = [...p.tracks].reverse().find((t) => t.kind === 'video');
  const onMain = p.clips.filter((c) => c.trackId === main?.id && isAudible(p, c));
  if (onMain.length) return onMain.sort((a, b) => a.start - b.start);
  // видео со звуком нет — берём записи голоса: озвучку, запись с микрофона и их очищенные копии
  const voice = (c: Clip) => /^(tts|capture|clean:)/.test(assetOf(p, c)?.source ?? '');
  const audible = p.clips.filter((c) => isAudible(p, c));
  const rest = audible.some(voice) ? audible.filter(voice) : audible;
  return rest.sort((a, b) => a.start - b.start);
}
export function speechClips(ids?: string[]): Clip[] {
  const st = getState();
  return speechClipsOf(st.project, ids?.length ? ids : st.selection);
}

/** Расшифровка клипа фразами во времени таймлайна — так её получает AI */
export async function clipTranscript(clipId: string, opts: SttOptions & { words?: boolean } = {}) {
  const p = getState().project;
  const c = p.clips.find((x) => x.id === clipId);
  if (!c) throw new Error(tx('клип "{0}" не найден', clipId));
  const a = assetOf(p, c);
  if (!a || !isAudible(p, c)) throw new Error(tx('в клипе {0} нет звука', clipId));
  const r = await transcribeAsset(a.id, a.name, opts);
  const words = wordsOfClip(c, r.words);
  const shift = (list: TimedWord[]) => list.map(([t0, t1, s]) => [round(c.start + t0), round(c.start + t1), s] as TimedWord);
  return { language: r.language, phrases: shift(phrasesOf(words)), ...(opts.words ? { words: shift(words) } : {}) };
}

const CAPTIONS_LIB = 'lib_speechcaptions';

function captionClip(item: LibItem, start: number, duration: number, words: TimedWord[], values?: Record<string, unknown>): AddSpec {
  return {
    type: 'component',
    start,
    duration,
    component: { name: tx('Субтитры'), libId: item.id, code: item.code, params: item.params ?? [], values: { ...(values ?? {}), words: JSON.stringify(words) } },
  };
}

/** Клипы субтитров для клипов с речью — без изменения проекта. pid — где лежат медиафайлы. */
export async function captionSpecs(p: Project, clips: Clip[], lib: LibItem[], opts: { values?: Record<string, unknown> } & SttOptions = {}, pid = p.id): Promise<{ clipId: string; words: number; spec: AddSpec }[]> {
  const item = lib.find((x) => x.id === CAPTIONS_LIB);
  if (!item?.code) throw new Error(tx('в библиотеке нет элемента «Субтитры по речи» — он нужен для субтитров'));
  const out: { clipId: string; words: number; spec: AddSpec }[] = [];
  for (const c of clips) {
    const a = assetOf(p, c);
    if (!a) continue;
    const r = await transcribeAsset(a.id, a.name, opts, pid);
    const words = wordsOfClip(c, r.words);
    if (words.length) out.push({ clipId: c.id, words: words.length, spec: captionClip(item, c.start, c.duration, words, opts.values) });
  }
  return out;
}

/**
 * Субтитры для клипов с речью, которые программа находит сама. Если в звуке основной видеодорожки
 * слов нет (там шум улицы или звук игры, а голос записан отдельно) — берутся остальные звучащие клипы.
 */
export async function captionSpecsAuto(p: Project, wanted: string[], lib: LibItem[], opts: { values?: Record<string, unknown> } & SttOptions = {}, pid = p.id) {
  const first = speechClipsOf(p, wanted);
  const out = await captionSpecs(p, first, lib, opts, pid);
  if (out.length || first.some((c) => wanted.includes(c.id))) return out;
  const rest = p.clips.filter((c) => isAudible(p, c) && !first.includes(c)).sort((a, b) => a.start - b.start);
  return rest.length ? captionSpecs(p, rest, lib, opts, pid) : out;
}

/** Разложить слова фраз по времени: внутри фразы — пропорционально длине слов. Время — от origin. */
export function phraseWords(phrases: TimedWord[], origin: number): TimedWord[] {
  const out: TimedWord[] = [];
  for (const [t0, t1, text] of phrases) {
    const tokens = String(text).split(/\s+/).filter(Boolean);
    const total = tokens.reduce((n, w) => n + w.length + 1, 0);
    let at = t0;
    for (const w of tokens) {
      const len = ((w.length + 1) / total) * Math.max(0.1, t1 - t0);
      out.push([round(at - origin), round(at + len - origin), w]);
      at += len;
    }
  }
  return out;
}

/**
 * Сделать субтитры, идущие точно за голосом: по клипу субтитров на каждый клип с речью.
 * С phrases ([[начало, конец, "текст"], ...] во времени таймлайна) — субтитры с готовым текстом, например переводом.
 */
export async function addCaptions(opts: { clipIds?: string[]; values?: Record<string, unknown>; phrases?: TimedWord[] } & SttOptions = {}): Promise<{ ids: string[]; words: number }> {
  const st = getState();
  const ids: string[] = [];
  if (opts.phrases?.length) {
    const item = st.library.find((x) => x.id === CAPTIONS_LIB);
    if (!item?.code) throw new Error(tx('в библиотеке нет элемента «Субтитры по речи» — он нужен для субтитров'));
    const ph = opts.phrases
      .filter((x) => Array.isArray(x) && String(x[2] ?? '').trim() && Number(x[1]) > Number(x[0]))
      .map((x) => [Number(x[0]), Number(x[1]), String(x[2]).trim()] as TimedWord)
      .sort((a, b) => a[0] - b[0]);
    if (!ph.length) throw new Error(tx('phrases: [[начало, конец, "текст"], ...] во времени таймлайна'));
    const start = Math.max(0, ph[0][0]);
    const end = Math.max(...ph.map((x) => x[1]));
    const words = phraseWords(ph, start);
    getState().commit((d) => {
      ids.push(addClip(d, captionClip(item, start, end - start, words, opts.values)).clip.id);
    });
    return { ids, words: words.length };
  }
  const wanted = opts.clipIds?.length ? opts.clipIds : st.selection;
  if (!st.project.clips.some((c) => isAudible(st.project, c))) throw new Error(tx('нет клипов со звуком: добавьте видео или запись голоса'));
  const ready = await captionSpecsAuto(st.project, wanted, st.library, opts);
  if (!ready.length) throw new Error(tx('речь не распознана: в выбранных клипах её не слышно'));
  getState().commit((d) => {
    for (const r of ready) {
      // пока шло распознавание, клип могли подвинуть — берём его свежее положение
      const live = d.clips.find((x) => x.id === r.clipId);
      ids.push(addClip(d, live ? { ...r.spec, start: live.start, duration: live.duration } : r.spec).clip.id);
    }
  });
  void api(`/api/library/${CAPTIONS_LIB}/use`, { method: 'POST' }).catch(() => {});
  return { ids, words: ready.reduce((n, r) => n + r.words, 0) };
}

/** Правка текста субтитров человеком: слова меняются, тайминг сохраняется */
export function retimeWords(old: TimedWord[], text: string): TimedWord[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length || !old.length) return [];
  if (tokens.length === old.length) return old.map((w, i) => [w[0], w[1], tokens[i]] as TimedWord);
  // слов стало больше или меньше — раскладываем их по прежнему отрезку времени пропорционально
  return tokens.map((tok, i) => {
    const f = tokens.length === 1 ? 0 : (i * (old.length - 1)) / (tokens.length - 1);
    const a = old[Math.floor(f)], b = old[Math.min(old.length - 1, Math.floor(f) + 1)];
    const k = f - Math.floor(f);
    const t0 = a[0] + (b[0] - a[0]) * k;
    return [round(t0), round(t0 + Math.max(0.08, a[1] - a[0])), tok] as TimedWord;
  });
}

// ---------- громкость ----------

async function speechRanges(p: Project, c: Clip): Promise<[number, number][]> {
  const a = assetOf(p, c);
  if (!a) return [];
  const res = await api<{ ranges: [number, number][] }>(`/api/projects/${p.id}/silence`, { body: { assetId: a.id, noiseDb: -38, minDuration: 0.3 } });
  const from = c.in, to = c.in + c.duration * c.speed;
  const out: [number, number][] = [];
  let cursor = from;
  for (const [s, e] of res.ranges) {
    if (e <= from || s >= to) continue;
    if (s > cursor + 0.05) out.push([cursor, Math.min(s, to)]);
    cursor = Math.max(cursor, e);
  }
  if (cursor < to - 0.05) out.push([cursor, to]);
  return out.map(([s, e]) => [c.start + (s - c.in) / c.speed, c.start + (e - c.in) / c.speed]);
}

/**
 * Музыка тише под голос: на музыкальных клипах появляются ключи громкости —
 * вниз, когда в остальных клипах звучит речь, и обратно в паузах.
 */
export async function duckMusic(opts: { musicIds?: string[]; voiceIds?: string[]; depth?: number; fade?: number } = {}): Promise<{ music: number; ranges: number }> {
  const st = getState();
  const p = st.project;
  const depth = Math.min(1, Math.max(0, opts.depth ?? 0.25));
  const fade = Math.min(2, Math.max(0.05, opts.fade ?? 0.3));
  const audible = p.clips.filter((c) => isAudible(p, c));
  const wanted = opts.musicIds?.length ? opts.musicIds : st.selection;
  let music = audible.filter((c) => wanted.includes(c.id) && c.type === 'audio');
  // музыку не указали — считаем музыкой длинные звуковые клипы, кроме озвучки
  if (!music.length) music = audible.filter((c) => c.type === 'audio' && c.duration >= 12 && assetOf(p, c)?.source !== 'tts');
  if (!music.length) throw new Error(tx('не понятно, какой клип — музыка: выделите музыкальный клип на аудиодорожке'));
  const musicIds = new Set(music.map((c) => c.id));
  // голосом считаются указанные клипы, а если их не назвали — всё остальное, что звучит
  const voices = opts.voiceIds?.length ? audible.filter((c) => opts.voiceIds!.includes(c.id) && !musicIds.has(c.id)) : audible.filter((c) => !musicIds.has(c.id));
  if (!voices.length) throw new Error(tx('кроме музыки нет клипов со звуком — приглушать не под что'));

  const all: [number, number][] = [];
  await withJob(tx('Музыка под голос'), tx('ищу, где звучит речь'), async () => {
    for (const v of voices) all.push(...(await speechRanges(p, v)));
  });
  all.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of all) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + fade * 2) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }

  getState().commit((d) => {
    for (const m of music) {
      const c = d.clips.find((x) => x.id === m.id);
      if (!c) continue;
      const end = clipEnd(c);
      const keys: { t: number; v: number; ease: 'linear' }[] = [];
      const push = (t: number, v: number) => {
        const lt = round(Math.min(c.duration, Math.max(0, t - c.start)));
        const prev = keys[keys.length - 1];
        if (prev && lt <= prev.t + 0.001) prev.v = v;
        else keys.push({ t: lt, v: round(v), ease: 'linear' });
      };
      const base = c.volume, low = base * depth;
      let inside = merged.some(([a, b]) => a <= c.start && b > c.start);
      push(c.start, inside ? low : base);
      for (const [a, b] of merged) {
        if (b <= c.start || a >= end) continue;
        if (a > c.start) {
          push(a - fade, base);
          push(a, low);
        }
        if (b < end) {
          push(b, low);
          push(b + fade, base);
        }
        inside = b >= end;
      }
      c.keyframes.volume = keys;
    }
  });
  return { music: music.length, ranges: merged.length };
}

/** Выровнять громкость клипов к одному уровню (по умолчанию −16 LUFS — привычно для соцсетей) */
export async function normalizeLoudness(opts: { ids?: string[]; target?: number } = {}): Promise<{ id: string; lufs: number; volume: number }[]> {
  const st = getState();
  const p = st.project;
  const target = Math.min(-6, Math.max(-30, opts.target ?? -16));
  const wanted = opts.ids?.length ? opts.ids : st.selection;
  let clips = p.clips.filter((c) => wanted.includes(c.id) && isAudible(p, c));
  if (!clips.length) clips = p.clips.filter((c) => isAudible(p, c));
  if (!clips.length) throw new Error(tx('нет клипов со звуком'));
  const out: { id: string; lufs: number; volume: number }[] = [];
  await withJob(tx('Громкость'), tx('измеряю громкость'), async () => {
    for (const c of clips) {
      try {
        const r = await api<{ lufs: number; peak: number | null }>(`/api/projects/${p.id}/loudness`, { body: { assetId: c.assetId, from: c.in, duration: c.duration * c.speed } });
        let gain = 10 ** ((target - r.lufs) / 20);
        // не даём пикам упереться в потолок
        if (r.peak !== null) gain = Math.min(gain, 10 ** ((-1 - r.peak) / 20));
        out.push({ id: c.id, lufs: r.lufs, volume: Math.round(Math.min(4, Math.max(0.05, gain)) * 100) / 100 });
      } catch {
        /* тихий клип — оставляем как есть */
      }
    }
  });
  if (!out.length) throw new Error(tx('не удалось измерить громкость: в клипах тишина'));
  getState().commit((d) => {
    for (const r of out) {
      const c = d.clips.find((x) => x.id === r.id);
      if (!c) continue;
      const k = r.volume / (c.volume || 1);
      c.volume = r.volume;
      // если громкость уже расписана по ключам — сдвигаем всю кривую
      if (c.keyframes.volume) c.keyframes.volume = c.keyframes.volume.map((kf) => ({ ...kf, v: round(kf.v * k) }));
    }
  });
  return out;
}

// ---------- ритм ----------

/** Найти доли в музыке клипа. Времена — на таймлайне. С markers ставит на них метки. */
export async function findBeats(clipId: string, opts: { markers?: boolean; every?: number } = {}): Promise<{ bpm: number; beats: number[]; confidence: number }> {
  const p = getState().project;
  const c = p.clips.find((x) => x.id === clipId);
  const a = c && assetOf(p, c);
  if (!c || !a || !(c.type === 'audio' || a.hasAudio)) throw new Error(tx('выделите клип с музыкой'));
  const r = await withJob(tx('Ритм: {0}', a.name), tx('ищу ритм'), () => api<{ bpm: number; beats: number[]; confidence: number }>(`/api/projects/${p.id}/beats`, { body: { assetId: a.id } }));
  const step = Math.max(1, Math.round(opts.every ?? 1));
  const beats = r.beats
    .map((b) => c.start + (b - c.in) / c.speed)
    .filter((t) => t >= c.start - 0.001 && t <= clipEnd(c))
    .filter((_, i) => i % step === 0)
    .map(round);
  if (opts.markers) {
    getState().commit((d) => {
      d.markers = beats.map((t) => ({ id: uid('m'), t, label: tx('ритм') }));
    });
  }
  return { bpm: r.bpm / step, beats, confidence: r.confidence };
}

// ---------- обложка ----------

/** Сохранить текущий кадр картинкой в папку экспорта проекта */
export async function saveCover(): Promise<{ file: string }> {
  const st = getState();
  const p = st.project;
  const r = new ExactRenderer(p, p.width, p.height);
  try {
    await r.render(snapFrame(p, st.time));
    const blob = await new Promise<Blob | null>((res) => r.canvas.toBlob(res, 'image/png'));
    if (!blob) throw new Error(tx('не удалось сохранить кадр'));
    const q = new URLSearchParams({ name: tx('{0} — обложка', p.name) });
    const res = await fetch(`/api/projects/${p.id}/cover?${q}`, { method: 'POST', body: blob });
    const data = (await res.json()) as { file?: string; error?: string };
    if (!res.ok || !data.file) throw new Error(data.error || tx('сервер не сохранил кадр'));
    return { file: data.file };
  } finally {
    r.dispose();
  }
}

// ---------- стоки ----------

export interface StockItem { id: string; source: string; kind: 'video' | 'image'; thumb: string; url: string; width: number; height: number; duration: number; author: string; page: string }

export function searchStock(q: string, kind: 'video' | 'image', count = 12): Promise<StockItem[]> {
  const p = getState().project;
  const orientation = p.height > p.width * 1.1 ? 'portrait' : p.width > p.height * 1.1 ? 'landscape' : '';
  const params = new URLSearchParams({ q, kind, orientation, count: String(count) });
  return api<{ items: StockItem[] }>(`/api/stock/search?${params}`).then((r) => r.items);
}

export function importStock(item: StockItem, query: string): Promise<Asset> {
  const name = `${query || item.source} — ${item.source}${item.author ? `, ${item.author}` : ''}`.slice(0, 80);
  return importFromUrl(item.url, name);
}
