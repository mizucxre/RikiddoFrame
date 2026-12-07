// Клиентская сторона ИИ: отправка сообщений, приём потока ответа и — главное —
// исполнение инструментов. ИИ правит проект теми же операциями, что и интерфейс.
import { api, socket } from '../api';
import { getState, useStore } from '../state/store';
import { applyOps, clipEnd, describeProject, makeClip, projectDuration, uid } from '../state/ops';
import { captureFrames, checkComponents, checkEffects } from '../engine/exact';
import { importFromUrl, libraryItemFromClips, refreshLibrary, runScript, saveLibraryItem, speakText } from '../actions';
import { listSources, requestCapture } from '../capture';
import { addCaptions, clipTranscript, duckMusic, findBeats, normalizeLoudness, searchStock, type TimedWord } from '../features';
import {
  addSfx, autoReframe, cleanNote, cleanVoice, describeStyle, detachAudio, freezeFrame, splitByScenes, dubPhrases, generateImage, loadStyle, makeShorts, removeFillers, saveStyle, saveVariant,
  type CleanStrength, type ImageAspect, type ShortSpec,
} from '../features2';
import type { Asset, ChatMessage, ChatPart, LibItem, Project } from '../types';
import { lang, td, tx } from '../i18n';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
interface ToolOut { content: Content[]; isError?: boolean; summary: string; detail?: string }

const round = (n: number) => Math.round(n * 1000) / 1000;
const text = (value: unknown): Content => ({ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) });

// ---------- чат ----------

let turnMark = 0;
/** Состояние проекта на начало хода AI: к нему возвращаются между вариантами монтажа */
let turnBase: Project = getState().project;
let turnId = '';

/** Фразы от AI приходят как {from, to, text} (или тройками) — приводим к [начало, конец, текст] */
function toPhrases(v: unknown): TimedWord[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => {
      const o = x as { from?: number; to?: number; text?: string };
      return (Array.isArray(x) ? [Number(x[0]), Number(x[1]), String(x[2] ?? '')] : [Number(o?.from), Number(o?.to), String(o?.text ?? '')]) as TimedWord;
    })
    .filter((x) => Number.isFinite(x[0]) && Number.isFinite(x[1]) && x[2].trim());
}

function patchLast(fn: (m: ChatMessage) => ChatMessage) {
  const chat = getState().chat;
  const i = chat.length - 1;
  if (i < 0 || chat[i].role !== 'assistant') return;
  const next = [...chat];
  next[i] = fn(chat[i]);
  useStore.setState({ chat: next });
}

function appendText(delta: string) {
  patchLast((m) => {
    const parts = [...m.parts];
    const last = parts[parts.length - 1];
    if (last?.kind === 'text') parts[parts.length - 1] = { kind: 'text', text: last.text + delta };
    else parts.push({ kind: 'text', text: delta.replace(/^\n+/, '') });
    return { ...m, parts };
  });
}

function upsertTool(part: Extract<ChatPart, { kind: 'tool' }>) {
  patchLast((m) => {
    const i = m.parts.findIndex((p) => p.kind === 'tool' && p.id === part.id);
    const parts = [...m.parts];
    if (i >= 0) parts[i] = { ...(parts[i] as typeof part), ...part };
    else parts.push(part);
    return { ...m, parts };
  });
}

function libraryIndex(lib: LibItem[]) {
  return lib.slice(0, 60).map((x) => ({
    id: x.id,
    kind: x.kind,
    name: x.name,
    about: x.description.length > 90 ? `${x.description.slice(0, 88)}…` : x.description,
    ...(x.params?.length ? { params: x.params.map((p) => p.key).join(',') } : {}),
    ...(x.appliesTo ? { for: x.appliesTo.join('/') } : {}),
  }));
}

export async function sendChat(message: string) {
  const st = getState();
  const body = message.trim();
  if (!body || st.aiBusy) return;
  turnMark = st.past.length;
  turnBase = st.project;
  turnId = uid('turn');
  useStore.setState({
    aiBusy: true,
    chat: [
      ...st.chat,
      { id: uid('m'), role: 'user', parts: [{ kind: 'text', text: body }] },
      { id: uid('m'), role: 'assistant', parts: [], pending: true },
    ],
  });
  try {
    await api('/api/ai/chat', {
      body: {
        provider: st.provider,
        model: st.model,
        web: st.webAccess,
        text: body,
        context: { time: round(st.time), selection: st.selection, project: describeProject(st.project), library: libraryIndex(st.library), lang },
      },
    });
  } catch (e) {
    finishTurn((e as Error).message);
  }
}

function finishTurn(error?: string, usage?: ChatMessage['usage']) {
  const st = getState();
  patchLast((m) => ({
    ...m,
    pending: false,
    usage,
    undoDepth: Math.max(0, st.past.length - turnMark),
    pastLen: st.past.length,
    parts: [
      ...m.parts.map((p) => (p.kind === 'tool' && p.status === 'run' ? { ...p, status: 'error' as const } : p)),
      ...(error ? [{ kind: 'error' as const, text: error }] : []),
    ],
  }));
  useStore.setState({ aiBusy: false });
}

export function stopChat() {
  void api('/api/ai/stop', { method: 'POST' }).catch(() => {});
}

export async function newChat() {
  await api('/api/ai/reset', { method: 'POST' }).catch(() => {});
  useStore.setState({ chat: [], aiBusy: false });
}

/** Откатить всё, что ИИ сделал за ход */
export function revertTurn(id: string) {
  const st = getState();
  const msg = st.chat.find((m) => m.id === id);
  if (!msg?.undoDepth || msg.pastLen !== st.past.length) return;
  for (let i = 0; i < msg.undoDepth; i++) getState().undo();
  useStore.setState({ chat: getState().chat.map((m) => (m.id === id ? { ...m, undoDepth: 0 } : m)) });
}

const EXTERNAL_TOOLS: Record<string, string> = { guide: tx('Справочник монтажа'), WebSearch: tx('Поиск в интернете'), WebFetch: tx('Чтение страницы'), web_search: tx('Поиск в интернете'), web_fetch: tx('Чтение страницы'), Shell: tx('Команда') };

export function initAi() {
  socket.on((msg) => {
    if (msg.type === 'tool') return void runTool(msg as unknown as { callId: string; name: string; args: Record<string, unknown> });
    if (msg.type !== 'ai') return;
    switch (msg.ev) {
      case 'text':
        appendText(String(msg.text ?? ''));
        break;
      case 'tool': {
        const input = (msg.input ?? {}) as Record<string, unknown>;
        const what = String(input.query ?? input.url ?? input.command ?? '');
        upsertTool({ kind: 'tool', id: String(msg.id), name: String(msg.name), summary: `${EXTERNAL_TOOLS[String(msg.name)] ?? String(msg.name)}${what ? `: ${what}` : ''}`, status: 'run' });
        break;
      }
      case 'tool_done':
        patchLast((m) => ({
          ...m,
          parts: m.parts.map((p) => (p.kind === 'tool' && p.id === msg.id && p.status === 'run' ? { ...p, status: msg.error ? ('error' as const) : ('ok' as const) } : p)),
        }));
        break;
      case 'notice':
        patchLast((m) => ({ ...m, parts: [...m.parts, { kind: 'error', text: td(String(msg.text)) }] }));
        break;
      case 'done':
        finishTurn(undefined, msg.usage as ChatMessage['usage']);
        break;
      case 'error':
        finishTurn(td(String(msg.text ?? tx('ошибка'))));
        break;
    }
  });
}

// ---------- инструменты ----------

const OP_WORDS: Record<string, string> = {
  add_clip: tx('добавил'), update_clip: tx('изменил'), remove_clip: tx('удалил'), split_clip: tx('разрезал'), cut: tx('вырезал'), close_gaps: tx('сомкнул'),
  add_track: tx('дорожка'), update_track: tx('дорожка'), remove_track: tx('дорожка'), set_project: tx('настройки'), add_from_library: tx('из библиотеки'), apply_preset: tx('пресет'), add_marker: tx('метка'),
  add_effect: tx('эффект'), remove_effect: tx('убрал эффект'), add_transition: tx('переход'), set_transition: tx('переход'), remove_transition: tx('убрал переход'), set_markers: tx('метки'), clear_markers: tx('метки'),
};

function summarizeOps(ops: { op: string }[]): string {
  const counts = new Map<string, number>();
  for (const o of ops) counts.set(OP_WORDS[o.op] ?? o.op, (counts.get(OP_WORDS[o.op] ?? o.op) ?? 0) + 1);
  return [...counts].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(', ');
}

const tools: Record<string, (args: Record<string, unknown>) => Promise<ToolOut>> = {
  async get_project(args) {
    const st = getState();
    return {
      summary: tx('Посмотрел проект'),
      content: [text({ playhead: round(st.time), selected: st.selection, project: describeProject(st.project, args.detail === 'full' ? 'full' : 'brief') })],
    };
  },

  async edit(args) {
    const st = getState();
    const ops = args.ops as { op: string; libId?: string }[];
    const before = st.project;
    const { project: next, results } = applyOps(before, ops, st.library);
    st.replace(next);
    for (const o of ops) {
      if ((o.op === 'add_from_library' || o.op === 'apply_preset' || o.op === 'add_effect') && o.libId) {
        const item = st.library.find((x) => x.id === o.libId || x.name === o.libId);
        if (item) void api(`/api/library/${item.id}/use`, { method: 'POST' }).catch(() => {});
      }
    }
    const errors = await verifyCode(before, next);
    return {
      summary: tx('Правки: {0}', summarizeOps(ops)),
      detail: errors.length ? errors.join('\n') : undefined,
      content: [text({ ok: true, results, duration: round(projectDuration(next)), ...(errors.length ? { code_errors: errors, hint: 'исправь код через update_clip (component или effects)' } : {}) })],
    };
  },

  async view_frames(args) {
    const p = getState().project;
    const dur = projectDuration(p);
    if (dur <= 0) return { summary: tx('Смотреть нечего'), isError: true, content: [text('проект пустой')] };
    const times = ((args.times as number[]) ?? []).map((t) => Math.min(Math.max(0, Number(t) || 0), Math.max(0, dur - 1 / p.fps))).slice(0, 12);
    if (!times.length) times.push(0);
    const shot = await captureFrames(p, times);
    return {
      summary: tx('Посмотрел кадры: {0}', times.map((t) => tx('{0} с', round(t))).join(', ')),
      content: [
        { type: 'image', data: shot.jpegBase64, mimeType: 'image/jpeg' },
        text(shot.errors.length ? `Кадры: ${times.join(', ')} с. Проблемы: ${shot.errors.join('; ')}` : `Кадры проекта в моменты ${times.map(round).join(', ')} с (кадр ${p.width}×${p.height}).`),
      ],
    };
  },

  async view_media(args) {
    const p = getState().project;
    const a = p.assets.find((x) => x.id === args.assetId);
    if (!a) throw new Error(tx('медиафайл "{0}" не найден', args.assetId));
    if (a.kind === 'audio') throw new Error(tx('это звук — смотреть нечего; для пауз есть detect_silence'));
    const tmp: Project = {
      version: 1, id: p.id, name: 'preview', width: a.width || 1280, height: a.height || 720, fps: 30, background: '#000',
      assets: [a], tracks: [{ id: 't', kind: 'video', name: 'V1', muted: false, hidden: false, locked: false }], markers: [],
      clips: [makeClip(a.kind, { id: 'c', trackId: 't', assetId: a.id, start: 0, duration: a.kind === 'image' ? 1 : a.duration })],
    };
    let times: number[];
    if (a.kind === 'image') times = [0];
    else if (Array.isArray(args.times) && args.times.length) times = (args.times as number[]).map((t) => Math.min(Math.max(0, Number(t) || 0), Math.max(0, a.duration - 0.05)));
    else {
      const n = Math.max(1, Math.min(12, Math.round(Number(args.count) || 8)));
      times = Array.from({ length: n }, (_, i) => round(((i + 0.5) * a.duration) / n));
    }
    const shot = await captureFrames(tmp, times);
    return {
      summary: tx('Посмотрел «{0}»', a.name),
      content: [
        { type: 'image', data: shot.jpegBase64, mimeType: 'image/jpeg' },
        text(`«${a.name}» (${a.width}×${a.height}${a.duration ? `, ${round(a.duration)} с` : ''}). Кадры исходника в моменты: ${times.map(round).join(', ')} с.`),
      ],
    };
  },

  async detect_silence(args) {
    const p = getState().project;
    const clip = args.clipId ? p.clips.find((c) => c.id === args.clipId) : undefined;
    if (args.clipId && !clip) throw new Error(tx('клип "{0}" не найден', args.clipId));
    const assetId = clip?.assetId ?? (args.assetId as string | undefined);
    if (!assetId) throw new Error(tx('нужен clipId или assetId'));
    const pad = Math.max(0, Number(args.padding ?? 0.08));
    const res = await api<{ ranges: [number, number][] }>(`/api/projects/${p.id}/silence`, { body: { assetId, noiseDb: args.noiseDb, minDuration: args.minDuration } });
    let ranges = res.ranges.map(([a, b]) => [a + pad, b - pad] as [number, number]).filter(([a, b]) => b - a > 0.05);
    if (clip) {
      ranges = ranges
        .map(([a, b]) => [clip.start + (a - clip.in) / clip.speed, clip.start + (b - clip.in) / clip.speed] as [number, number])
        .map(([a, b]) => [Math.max(clip.start, a), Math.min(clipEnd(clip), b)] as [number, number])
        .filter(([a, b]) => b - a > 0.05);
    }
    const total = ranges.reduce((s, [a, b]) => s + (b - a), 0);
    return {
      summary: tx('Нашёл паузы: {0} ({1} с)', ranges.length, round(total)),
      content: [text({ time: clip ? 'timeline' : 'source', ranges: ranges.map(([a, b]) => [round(a), round(b)]), total_silence: round(total), kept_padding: pad })],
    };
  },

  async library_get(args) {
    const item = getState().library.find((x) => x.id === args.id || x.name === args.id);
    if (!item) throw new Error(tx('в библиотеке нет "{0}"', args.id));
    return { summary: tx('Открыл «{0}» из библиотеки', item.name), content: [text(item)] };
  },

  async library_save(args) {
    const kind = args.kind as LibItem['kind'];
    let payload: Partial<LibItem> = {};
    const ids = (args.fromClipIds as string[] | undefined) ?? (args.fromClipId ? [String(args.fromClipId)] : []);
    if (ids.length) payload = libraryItemFromClips(kind, ids);
    if (ids.length && kind === 'effect') payload = libraryItemFromClips(kind, ids, Number(args.effectIndex) || 0);
    for (const k of ['code', 'params', 'duration', 'preset', 'clips', 'id'] as const) if (args[k] !== undefined) (payload as Record<string, unknown>)[k] = args[k];
    const saved = await saveLibraryItem({ ...payload, kind, name: String(args.name), description: String(args.description ?? ''), tags: (args.tags as string[]) ?? [] });
    if (kind === 'component' && args.fromClipId) {
      // связываем клип с записью библиотеки
      getState().commit((d) => {
        const c = d.clips.find((x) => x.id === args.fromClipId);
        if (c?.component) c.component.libId = saved.id;
      });
    }
    await refreshLibrary();
    return { summary: tx('Сохранил в библиотеку: «{0}»', saved.name), content: [text({ ok: true, id: saved.id, kind: saved.kind, name: saved.name })] };
  },

  async run_script(args) {
    const st = getState();
    let code = args.code ? String(args.code) : '';
    let params = (args.params ?? {}) as Record<string, unknown>;
    let title = tx('Сценарий');
    if (args.libId) {
      const item = st.library.find((x) => x.id === args.libId || x.name === args.libId);
      if (!item || item.kind !== 'script' || !item.code) throw new Error(tx('в библиотеке нет сценария "{0}"', args.libId));
      code = item.code;
      title = tx('Сценарий «{0}»', item.name);
      const defaults: Record<string, unknown> = {};
      for (const d of item.params ?? []) defaults[d.key] = d.default;
      params = { ...defaults, ...params };
      void api(`/api/library/${item.id}/use`, { method: 'POST' }).catch(() => {});
    }
    if (!code) throw new Error(tx('нужен libId или code'));
    const before = st.project;
    const r = await runScript(code, params);
    const errors = await verifyCode(before, getState().project);
    return {
      summary: r.count ? `${title}: ${summarizeOps(r.ops)}` : tx('{0}: менять нечего', title),
      detail: errors.length ? errors.join('\n') : undefined,
      content: [text({ ok: true, operations: r.count, results: r.results, duration: round(projectDuration(getState().project)), ...(errors.length ? { code_errors: errors } : {}) })],
    };
  },

  async speak(args) {
    const body = String(args.text ?? '');
    const start = args.start === undefined || args.start === null ? null : Number(args.start);
    const asset = await speakText({
      text: body,
      voice: args.voice ? String(args.voice) : undefined,
      speed: args.speed ? Number(args.speed) : undefined,
      instructions: args.instructions ? String(args.instructions) : undefined,
      name: args.name ? String(args.name) : undefined,
      start,
      allowDownload: true,
    });
    return {
      summary: tx('Озвучил: «{0}{1}» ({2} с)', body.slice(0, 36), body.length > 36 ? '…' : '', round(asset.duration)),
      content: [text({ ok: true, assetId: asset.id, duration: round(asset.duration), ...(start !== null ? { placed_at: start } : { note: 'запись в медиа; поставь её на таймлайн через edit' }) })],
    };
  },

  async transcribe(args) {
    const r = await clipTranscript(String(args.clipId), { language: args.language ? String(args.language) : undefined, words: Boolean(args.words) });
    return {
      summary: tx('Расшифровал речь: фраз — {0}', r.phrases.length),
      content: [text({ time: 'timeline', language: r.language, phrases: r.phrases, ...(r.words ? { words: r.words } : {}), ...(r.phrases.length ? {} : { note: 'речь не распознана' }) })],
    };
  },

  async add_captions(args) {
    const r = await addCaptions({
      clipIds: args.clipIds as string[] | undefined,
      language: args.language ? String(args.language) : undefined,
      values: args.values as Record<string, unknown> | undefined,
      phrases: toPhrases(args.phrases),
    });
    return { summary: tx('Сделал субтитры по речи: слов — {0}', r.words), content: [text({ ok: true, clipIds: r.ids, words: r.words })] };
  },

  async audio_tools(args) {
    const action = String(args.action);
    if (action === 'beats') {
      if (!args.clipId) throw new Error(tx('для beats нужен clipId музыкального клипа'));
      const r = await findBeats(String(args.clipId), { markers: Boolean(args.markers), every: args.every ? Number(args.every) : undefined });
      return {
        summary: tx('Нашёл ритм: {0} уд/мин, долей — {1}', Math.round(r.bpm), r.beats.length),
        content: [text({ bpm: r.bpm, confidence: r.confidence, time: 'timeline', beats: r.beats.slice(0, 600), ...(args.markers ? { markers: 'поставлены' } : {}) })],
      };
    }
    if (action === 'duck') {
      const r = await duckMusic({ musicIds: args.ids as string[] | undefined, voiceIds: args.voiceIds as string[] | undefined, depth: args.depth as number | undefined, fade: args.fade as number | undefined });
      return { summary: tx('Приглушил музыку под голос: участков речи — {0}', r.ranges), content: [text({ ok: true, music_clips: r.music, speech_ranges: r.ranges })] };
    }
    if (action === 'normalize') {
      const r = await normalizeLoudness({ ids: args.ids as string[] | undefined, target: args.target as number | undefined });
      return { summary: tx('Выровнял громкость: клипов — {0}', r.length), content: [text({ ok: true, clips: r })] };
    }
    if (action === 'clean') {
      const r = await cleanVoice({ clipIds: args.ids as string[] | undefined, strength: args.strength as CleanStrength | undefined });
      return { summary: cleanNote(r), content: [text({ ok: true, clips: r.clips, files: r.files, noise_db: r.noise, note: 'исходники клипов заменены копиями с чистым звуком' })] };
    }
    throw new Error(tx('action: beats, duck, normalize или clean'));
  },

  async search_stock(args) {
    const kind = args.kind === 'image' ? 'image' : 'video';
    const items = await searchStock(String(args.query), kind, Math.min(15, Number(args.count) || 8));
    return {
      summary: tx('Поискал на стоках: «{0}» — {1}', String(args.query), items.length),
      content: [text({ items: items.map((x) => ({ url: x.url, kind: x.kind, w: x.width, h: x.height, ...(x.duration ? { dur: x.duration } : {}), source: x.source, author: x.author })) })],
    };
  },

  async download_media(args) {
    const asset = await importFromUrl(String(args.url), args.name ? String(args.name) : undefined);
    return { summary: tx('Скачал «{0}»', asset.name), content: [text(describeAsset(asset))] };
  },

  async capture_screen(args) {
    const mode = String(args.mode);
    const sources = await listSources();
    if (mode === 'list') {
      if (!window.rikiddo) {
        return { summary: tx('Список окон'), content: [text('Редактор открыт в браузере: список окон недоступен. Вызывай mode "video" или "image" без source — человек сам выберет окно в системном диалоге.')] };
      }
      return { summary: tx('Посмотрел список окон'), content: [text(sources)] };
    }
    if (mode !== 'video' && mode !== 'image') throw new Error(tx('mode: list, video или image'));
    let source = sources.find((s) => s.id === args.source);
    if (!source && args.source) {
      const q = String(args.source).toLowerCase();
      source = sources.find((s) => s.name.toLowerCase().includes(q));
      if (!source && window.rikiddo) throw new Error(tx('окно "{0}" не найдено. Доступные: {1}', args.source, sources.map((s) => s.name).join('; ')));
    }
    const duration = Math.min(120, Math.max(1, Number(args.duration) || 10));
    const asset = await requestCapture({ by: 'ai', mode, sourceId: source?.id, sourceName: source?.name, duration });
    if (!asset) return { summary: tx('Запись экрана отклонена'), isError: true, content: [text('пользователь отклонил запись экрана')] };
    return { summary: mode === 'video' ? tx('Записал экран: «{0}»', asset.name) : tx('Снял экран: «{0}»', asset.name), content: [text(describeAsset(asset))] };
  },
  async remove_fillers(args) {
    const r = await removeFillers({ clipIds: args.clipIds as string[] | undefined, words: args.words as string[] | undefined, language: args.language ? String(args.language) : undefined });
    return {
      summary: r.removed.length ? tx('Вырезал слова-паразиты: {0} ({1} с)', r.removed.length, r.seconds) : tx('Слов-паразитов не нашёл'),
      content: [text({ ok: true, removed: r.removed.slice(0, 200), seconds: r.seconds, duration: round(projectDuration(getState().project)) })],
    };
  },

  async reframe(args) {
    const r = await autoReframe({ clipIds: args.clipIds as string[] | undefined, format: args.format ? String(args.format) : undefined });
    return {
      summary: tx('Автокадр: {0}×{1}, клипов — {2}', r.width, r.height, r.clips),
      content: [text({ ok: true, width: r.width, height: r.height, clips: r.clips, person_found_in: r.tracked, ...(r.tracked < r.clips ? { note: 'где человека не нашлось или следить не нужно, клип стоит по центру' } : {}) })],
    };
  },

  async make_shorts(args) {
    const made = await makeShorts((args.segments as ShortSpec[]) ?? [], {
      vertical: args.vertical as boolean | undefined,
      captions: args.captions as boolean | undefined,
      language: args.language ? String(args.language) : undefined,
    });
    patchLast((m) => ({ ...m, parts: [...m.parts, { kind: 'projects', items: made.map((x) => ({ id: x.id, name: x.name, duration: x.duration })) }] }));
    return {
      summary: tx('Нарезал шортсы: {0}', made.length),
      content: [text({ ok: true, projects: made, note: 'это отдельные проекты, текущий не менялся; пользователь видит кнопки, чтобы открыть каждый' })],
    };
  },

  async dub(args) {
    const r = await dubPhrases({
      phrases: toPhrases(args.phrases),
      voice: args.voice ? String(args.voice) : undefined,
      speed: args.speed ? Number(args.speed) : undefined,
      original: args.original === undefined ? undefined : Number(args.original),
      originalIds: args.originalIds as string[] | undefined,
    });
    return {
      summary: tx('Дубляж: фраз — {0}', r.clips),
      content: [text({ ok: true, clips: r.clips, sped_up: r.sped, ...(r.cut.length ? { cut: r.cut, hint: 'эти фразы не поместились в своё время и обрезаны — сократи их текст и озвучь заново' } : {}) })],
    };
  },

  async generate_image(args) {
    const start = args.start === undefined || args.start === null ? null : Number(args.start);
    const asset = await generateImage({
      prompt: String(args.prompt ?? ''),
      aspect: ['portrait', 'landscape', 'square'].includes(String(args.aspect)) ? (String(args.aspect) as ImageAspect) : undefined,
      name: args.name ? String(args.name) : undefined,
      start,
      duration: args.duration ? Number(args.duration) : undefined,
    });
    return { summary: tx('Нарисовал картинку: «{0}»', asset.name), content: [text({ ...describeAsset(asset), ...(start !== null ? { placed_at: start } : {}) })] };
  },

  async style_memory(args) {
    if (args.action === 'learn') {
      return { summary: tx('Посмотрел оформление проекта'), content: [text({ current_notes: (await loadStyle()) || 'пусто', this_project: describeStyle(getState().project) })] };
    }
    const notes = await saveStyle(String(args.notes ?? ''));
    return { summary: notes ? tx('Запомнил стиль') : tx('Очистил заметки о стиле'), content: [text({ ok: true, saved_chars: notes.length })] };
  },

  async sfx(args) {
    const asset = await addSfx(String(args.kind), { start: Number(args.start) || 0, volume: args.volume === undefined ? undefined : Number(args.volume) });
    return { summary: tx('Звук: {0}', asset.name.replace(/\.wav$/, '')), content: [text({ ok: true, assetId: asset.id, duration: round(asset.duration) })] };
  },

  async video_tools(args) {
    const id = String(args.clipId);
    if (args.action === 'scenes') {
      const r = await splitByScenes(id, { threshold: args.threshold as number | undefined });
      return { summary: tx('Смены сцен: {0}', r.cuts.length), content: [text({ ok: true, cuts: r.cuts, note: r.cuts.length ? 'клип разрезан в этих точках таймлайна' : 'смен планов не найдено' })] };
    }
    if (args.action === 'detach_audio') {
      const r = detachAudio([id]);
      return { summary: tx('Отделил звук'), content: [text({ ok: true, audioClipIds: r.ids })] };
    }
    if (args.action === 'freeze') {
      const r = await freezeFrame({ clipId: id, at: args.at === undefined ? undefined : Number(args.at), duration: args.duration === undefined ? undefined : Number(args.duration) });
      return { summary: tx('Стоп-кадр {0} с', r.duration), content: [text({ ok: true, clipId: r.id, duration: r.duration })] };
    }
    throw new Error('action: scenes, detach_audio или freeze');
  },

  async variants(args) {
    const n = saveVariant(turnBase, turnId, String(args.name ?? ''), String(args.note ?? ''));
    return {
      summary: tx('Вариант готов: «{0}»', String(args.name ?? n)),
      content: [text({ ok: true, variants_saved: n, note: 'проект возвращён к состоянию на начало хода — делай следующий вариант или заканчивай; выбирать будет пользователь' })],
    };
  },
};

/** Пробный прогон кода, который изменился за правку: элементы и эффекты */
async function verifyCode(before: Project, next: Project): Promise<string[]> {
  const prev = new Map(before.clips.map((c) => [c.id, c]));
  const comps = next.clips.filter((c) => c.component && prev.get(c.id)?.component !== c.component).map((c) => c.id);
  const fx = next.clips.filter((c) => c.effects?.length && prev.get(c.id)?.effects !== c.effects).map((c) => c.id);
  return [...(comps.length ? await checkComponents(next, comps) : []), ...(fx.length ? await checkEffects(next, fx) : [])];
}

function describeAsset(a: Asset) {
  return { ok: true, assetId: a.id, name: a.name, kind: a.kind, ...(a.duration ? { dur: round(a.duration) } : {}), ...(a.kind !== 'audio' ? { w: a.width, h: a.height } : {}) };
}

async function runTool(call: { callId: string; name: string; args: Record<string, unknown> }) {
  const handler = tools[call.name];
  const partId = `t_${call.callId}`;
  upsertTool({ kind: 'tool', id: partId, name: call.name, summary: tx('Работаю…'), status: 'run' });
  let out: ToolOut;
  try {
    if (!handler) throw new Error(tx('нет инструмента {0}', call.name));
    out = await handler(call.args ?? {});
  } catch (e) {
    const message = (e as Error).message || String(e);
    out = { isError: true, summary: tx('Не получилось'), detail: message, content: [text(message)] };
  }
  upsertTool({ kind: 'tool', id: partId, name: call.name, summary: out.summary, detail: out.detail, status: out.isError ? 'error' : 'ok' });
  socket.send({ type: 'tool_result', callId: call.callId, content: out.content, isError: Boolean(out.isError) });
}
