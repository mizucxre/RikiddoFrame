// Действия редактора, которые вызываются из интерфейса: проекты, импорт, буфер обмена, библиотека.
import { api, socket, uploadFile } from './api';
import { getState, useStore, type ProjectInfo } from './state/store';
import {
  addClip, applyOps, applyPreset, assignProps, clipEnd, describeProject, extractPreset, isFree, makeClip, newProject, pickTrack, projectDuration,
  removeAsset, removeClips, snapFrame, splitClip, uid, DEFAULT_TEXT, type OpResult,
} from './state/ops';
import { componentHost } from './engine/sandbox';
import type { Asset, Clip, LibItem, Project, ProviderStatus, TemplateClip, TextStyle } from './types';
import { engine } from './engine/engine';
import { tx } from './i18n';

const fail = (e: unknown) => getState().toast((e as Error).message || String(e), 'error');

// ---------- запуск и проекты ----------

interface Boot { projects: ProjectInfo[]; settings: Record<string, unknown>; library: LibItem[]; dataDir?: string }

export async function boot() {
  socket.connect();
  socket.on((msg) => {
    if (msg.type === 'asset' && msg.pid === getState().project.id) mergeAsset(msg.asset as Partial<Asset> & { id: string });
  });
  const data = await api<Boot>('/api/boot');
  const s = data.settings;
  useStore.setState({
    projects: data.projects,
    library: data.library,
    provider: (s.provider as never) ?? 'claude',
    model: (s.model as string) ?? '',
    webAccess: s.webAccess !== false,
    dataDir: data.dataDir ?? '',
  });
  const last = data.projects.find((p) => p.id === s.lastProjectId) ?? data.projects[0];
  if (last) await openProject(last.id);
  else await createProject({});
  useStore.setState({ ready: true });
  startAutosave();
  void refreshProviders();
}

/** Обновить список провайдеров AI. keepChoice — не переключать на другой, даже если в выбранный не выполнен вход (окно настроек). */
export async function refreshProviders(keepChoice = false) {
  try {
    const providers = await api<ProviderStatus[]>('/api/ai/providers');
    const st = getState();
    const current = providers.find((p) => p.id === st.provider);
    const patch: Record<string, unknown> = { providers };
    if (!current?.loggedIn) {
      if (keepChoice) return void useStore.setState(patch);
      const ready = providers.find((p) => p.loggedIn);
      if (ready) {
        patch.provider = ready.id;
        patch.model = ready.models[0]?.id ?? '';
      }
    } else if (!current.models.some((m) => m.id === st.model)) {
      patch.model = current.models[0]?.id ?? '';
    }
    useStore.setState(patch);
  } catch (e) {
    fail(e);
  }
}

export function saveSettings(patch: Record<string, unknown>) {
  void api('/api/settings', { body: patch }).catch(() => {});
}

export async function openProject(id: string) {
  await flushSave();
  const p = await api<Project>(`/api/projects/${id}`);
  if (!p.markers) p.markers = [];
  getState().loadProject(p);
  useStore.setState({ chat: [] });
  void api('/api/ai/reset', { method: 'POST' }).catch(() => {});
  saveSettings({ lastProjectId: id });
}

export async function createProject(opts: { name?: string; width?: number; height?: number; fps?: number }) {
  await flushSave();
  const p = newProject(opts.name || tx('Новый проект'), opts.width ?? 1080, opts.height ?? 1920, opts.fps ?? 30);
  await api(`/api/projects/${p.id}`, { method: 'PUT', body: p });
  getState().loadProject(p);
  useStore.setState({ chat: [] });
  void api('/api/ai/reset', { method: 'POST' }).catch(() => {});
  saveSettings({ lastProjectId: p.id });
  await refreshProjects();
}

export async function refreshProjects() {
  useStore.setState({ projects: await api<ProjectInfo[]>('/api/projects') });
}

export async function deleteProject(id: string) {
  await api(`/api/projects/${id}`, { method: 'DELETE' });
  await refreshProjects();
  if (getState().project.id === id) {
    const next = getState().projects[0];
    if (next) await openProject(next.id);
    else await createProject({});
  }
}

let saveTimer = 0;
let saving: Promise<void> | null = null;

async function saveNow() {
  const st = getState();
  if (st.revision === st.savedRevision || st.gestureBase) return;
  const rev = st.revision;
  try {
    await api(`/api/projects/${st.project.id}`, { method: 'PUT', body: st.project });
    if (getState().project.id === st.project.id) useStore.setState({ savedRevision: rev });
  } catch (e) {
    fail(e);
  }
}

export async function flushSave() {
  clearTimeout(saveTimer);
  if (saving) await saving;
  saving = saveNow().finally(() => (saving = null));
  await saving;
}

function startAutosave() {
  useStore.subscribe((s, prev) => {
    if (s.revision === prev.revision || s.revision === s.savedRevision) return;
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void flushSave(), 700);
  });
  window.addEventListener('beforeunload', () => {
    const st = getState();
    if (st.revision !== st.savedRevision) {
      void fetch(`/api/projects/${st.project.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(st.project), keepalive: true });
    }
  });
}

// ---------- медиа ----------

/** Подмешать фоновые данные файла (лента кадров, пики) во все версии проекта, включая историю */
function mergeAsset(patch: Partial<Asset> & { id: string }) {
  const apply = (p: Project): Project =>
    p.assets.some((a) => a.id === patch.id) ? { ...p, assets: p.assets.map((a) => (a.id === patch.id ? { ...a, ...patch } : a)) } : p;
  const st = getState();
  const v = st.variants;
  useStore.setState({
    project: apply(st.project), past: st.past.map(apply), future: st.future.map(apply), revision: st.revision + 1,
    ...(v ? { variants: { ...v, base: apply(v.base), items: v.items.map((x) => ({ ...x, project: apply(x.project) })) } } : {}),
  });
}

export function registerAsset(asset: Asset) {
  getState().commit((d) => {
    if (!d.assets.some((a) => a.id === asset.id)) d.assets.push(asset);
  });
}

let jobSeq = 1;

export async function importFiles(files: File[]): Promise<Asset[]> {
  const pid = getState().project.id;
  const out: Asset[] = [];
  for (const file of files) {
    const id = jobSeq++;
    const setJob = (progress: number, note: string) =>
      useStore.setState({ imports: [...getState().imports.filter((j) => j.id !== id), { id, name: file.name, progress, note }] });
    setJob(0, tx('загрузка'));
    try {
      let asset: Asset;
      const diskPath = window.rikiddo?.pathForFile?.(file);
      if (diskPath) {
        setJob(1, tx('обработка'));
        asset = await api<Asset>(`/api/projects/${pid}/media/link`, { body: { path: diskPath } });
      } else {
        asset = await uploadFile<Asset>(pid, file, file.name, { onProgress: (k) => setJob(k, k < 1 ? tx('загрузка') : tx('обработка')) });
      }
      registerAsset(asset);
      out.push(asset);
    } catch (e) {
      getState().toast(`${file.name}: ${(e as Error).message}`, 'error');
    } finally {
      useStore.setState({ imports: getState().imports.filter((j) => j.id !== id) });
    }
  }
  return out;
}

export async function importFromUrl(url: string, name?: string): Promise<Asset> {
  const pid = getState().project.id;
  const id = jobSeq++;
  useStore.setState({ imports: [...getState().imports, { id, name: name || url, progress: 1, note: tx('скачивание') }] });
  try {
    const asset = await api<Asset>(`/api/projects/${pid}/media/url`, { body: { url, name } });
    registerAsset(asset);
    return asset;
  } finally {
    useStore.setState({ imports: getState().imports.filter((j) => j.id !== id) });
  }
}

export function deleteAsset(assetId: string) {
  getState().commit((d) => removeAsset(d, assetId));
}

export function addAssetToTimeline(assetId: string, opts: { start?: number; trackId?: string } = {}) {
  const st = getState();
  const asset = st.project.assets.find((a) => a.id === assetId);
  if (!asset) return;
  let newId = '';
  try {
    st.commit((d) => {
      // первое видео задаёт формат пустого проекта
      if (asset.kind === 'video' && d.clips.length === 0 && asset.width && asset.height) {
        d.width = Math.round(asset.width / 2) * 2;
        d.height = Math.round(asset.height / 2) * 2;
        if (asset.fps >= 10 && asset.fps <= 120) d.fps = Math.round(asset.fps);
      }
      const spec = { type: asset.kind, assetId, start: opts.start, trackId: opts.trackId };
      try {
        newId = addClip(d, spec).clip.id;
      } catch {
        newId = addClip(d, { ...spec, trackId: undefined }).clip.id;
      }
    });
    if (newId) st.select([newId]);
  } catch (e) {
    fail(e);
  }
}

export function addTextClip(style: Partial<TextStyle> = {}, extra: Partial<Clip> = {}) {
  const st = getState();
  const p = st.project;
  let newId = '';
  st.commit((d) => {
    const { clip } = addClip(d, {
      type: 'text',
      start: snapFrame(p, st.time),
      duration: 3,
      text: { ...DEFAULT_TEXT, size: Math.round(Math.min(p.width, p.height) * 0.085), ...style },
      ...(extra as Record<string, unknown>),
    });
    newId = clip.id;
  });
  st.select([newId]);
  useStore.setState({ leftTab: 'props' });
}

// ---------- правка таймлайна ----------

export function splitAtPlayhead() {
  const st = getState();
  const t = snapFrame(st.project, st.time);
  const targets = st.project.clips.filter((c) => {
    if (t <= c.start + 1e-4 || t >= clipEnd(c) - 1e-4) return false;
    if (st.selection.length) return st.selection.includes(c.id);
    return !st.project.tracks.find((tr) => tr.id === c.trackId)?.locked;
  });
  if (!targets.length) return;
  st.commit((d) => {
    for (const c of targets) splitClip(d, c.id, t);
  });
}

export function deleteSelection(ripple = false) {
  const st = getState();
  if (!st.selection.length) return;
  st.commit((d) => removeClips(d, st.selection.filter((id) => d.clips.some((c) => c.id === id)), ripple));
  st.select([]);
}

let clipboard: Clip[] = [];

export function copySelection() {
  const st = getState();
  clipboard = st.project.clips.filter((c) => st.selection.includes(c.id)).map((c) => JSON.parse(JSON.stringify(c)));
  if (clipboard.length) st.toast(tx('Скопировано: {0}', clipboard.length), 'info');
}

function placeCopies(clips: Clip[], at: number) {
  const st = getState();
  if (!clips.length) return;
  const base = Math.min(...clips.map((c) => c.start));
  const ids: string[] = [];
  st.commit((d) => {
    for (const src of [...clips].sort((a, b) => a.start - b.start)) {
      const c: Clip = JSON.parse(JSON.stringify(src));
      c.id = uid('c');
      c.start = snapFrame(d, at + (src.start - base));
      const sameTrack = d.tracks.find((t) => t.id === src.trackId && !t.locked);
      c.trackId = sameTrack && isFree(d, sameTrack.id, c.start, clipEnd(c)) ? sameTrack.id : pickTrack(d, c.type, c.start, clipEnd(c));
      d.clips.push(c);
      ids.push(c.id);
    }
  });
  st.select(ids);
}

export function paste() {
  placeCopies(clipboard, getState().time);
}

export function duplicateSelection() {
  const st = getState();
  const clips = st.project.clips.filter((c) => st.selection.includes(c.id));
  if (!clips.length) return;
  placeCopies(clips, Math.max(...clips.map(clipEnd)));
}

export function selectAll() {
  const st = getState();
  st.select(st.project.clips.map((c) => c.id));
}

export function stepFrames(n: number) {
  const st = getState();
  engine.pause();
  engine.seek(snapFrame(st.project, st.time) + n / st.project.fps);
}

export function jumpToEdge(dir: -1 | 1) {
  const st = getState();
  const edges = [0, projectDuration(st.project), ...st.project.clips.flatMap((c) => [c.start, clipEnd(c)])].sort((a, b) => a - b);
  const eps = 0.5 / st.project.fps;
  const target = dir > 0 ? edges.find((e) => e > st.time + eps) : [...edges].reverse().find((e) => e < st.time - eps);
  if (target !== undefined) engine.seek(target);
}

// ---------- библиотека ----------

export async function refreshLibrary() {
  useStore.setState({ library: await api<LibItem[]>('/api/library') });
}

export async function saveLibraryItem(item: Partial<LibItem>): Promise<LibItem> {
  const saved = await api<LibItem>('/api/library', { body: item });
  await refreshLibrary();
  return saved;
}

/** Собрать запись библиотеки из клипов проекта */
export function libraryItemFromClips(kind: LibItem['kind'], clipIds: string[], effectIndex = 0): Partial<LibItem> {
  const p = getState().project;
  const clips = clipIds.map((id) => p.clips.find((c) => c.id === id)).filter(Boolean) as Clip[];
  if (!clips.length) throw new Error(tx('клипы не найдены'));
  if (kind === 'script') throw new Error(tx('сценарий сохраняется из кода: передайте code и params'));
  if (kind === 'effect') {
    const fx = clips[0].effects?.[effectIndex];
    if (!fx) throw new Error(tx('у клипа {0} нет эффекта с номером {1}', clips[0].id, effectIndex));
    return { kind, code: fx.code, params: fx.params.map((d) => ({ ...d, default: fx.values[d.key] ?? d.default })) };
  }
  if (kind === 'component') {
    const c = clips[0];
    if (!c.component) throw new Error(tx('клип {0} — не элемент, у него нет кода', c.id));
    // текущие значения становятся значениями по умолчанию
    const params = c.component.params.map((d) => ({ ...d, default: c.component!.values[d.key] ?? d.default }));
    return { kind, code: c.component.code, params, duration: Math.round(c.duration * 100) / 100 };
  }
  if (kind === 'preset') {
    const c = clips[0];
    return { kind, preset: extractPreset(c), appliesTo: c.type === 'text' ? ['text'] : c.type === 'audio' ? ['audio'] : ['video', 'image', 'component', 'text'] };
  }
  const base = Math.min(...clips.map((c) => c.start));
  const order = p.tracks.map((t) => t.id);
  const layers = [...new Set(clips.map((c) => c.trackId))].sort((a, b) => order.indexOf(b) - order.indexOf(a));
  const tpl: TemplateClip[] = clips
    .filter((c) => c.type === 'text' || c.type === 'component')
    .map((c) => {
      const { id: _id, trackId, assetId: _a, ...rest } = JSON.parse(JSON.stringify(c)) as Clip;
      return { ...rest, start: c.start - base, layer: layers.indexOf(trackId) } as TemplateClip;
    });
  if (!tpl.length) throw new Error(tx('в шаблон можно сохранить только текст и элементы (медиафайлы привязаны к проекту)'));
  return { kind, clips: tpl };
}

export async function deleteLibraryItem(id: string) {
  await api(`/api/library/${id}`, { method: 'DELETE' });
  await refreshLibrary();
}

export function useLibraryItem(item: LibItem, overrides?: Record<string, unknown>) {
  const st = getState();
  const p = st.project;
  try {
    if (item.kind === 'script') {
      const params: Record<string, unknown> = {};
      for (const d of item.params ?? []) params[d.key] = d.default;
      void runScript(item.code ?? '', { ...params, ...(overrides ?? {}) })
        .then((r) => st.toast(r.count ? tx('«{0}»: применено операций — {1}', item.name, r.count) : tx('«{0}»: менять нечего', item.name), 'ok'))
        .catch(fail);
    } else if (item.kind === 'effect') {
      const ids = st.selection.filter((id) => p.clips.some((c) => c.id === id && c.type !== 'audio'));
      if (!ids.length) return st.toast(tx('Сначала выделите клип, на который наложить эффект'), 'info');
      st.commit((d) => {
        for (const id of ids) {
          const c = d.clips.find((x) => x.id === id)!;
          assignProps(d, c, { effects: [...(c.effects ?? []), { name: item.name, libId: item.id, code: item.code, params: item.params ?? [], values: overrides ?? {} }] });
        }
      });
      useStore.setState({ leftTab: 'props' });
    } else if (item.kind === 'preset') {
      const ids = st.selection.filter((id) => p.clips.some((c) => c.id === id));
      if (!ids.length) return st.toast(tx('Сначала выделите клип, на который наложить пресет'), 'info');
      st.commit((d) => applyPreset(d, ids, item.preset ?? {}));
    } else if (item.kind === 'component') {
      let newId = '';
      st.commit((d) => {
        newId = addClip(d, {
          type: 'component',
          start: snapFrame(p, st.time),
          duration: item.duration ?? 4,
          component: { name: item.name, libId: item.id, code: item.code, params: item.params ?? [], values: {} },
        }).clip.id;
      });
      st.select([newId]);
      useStore.setState({ leftTab: 'props' });
    } else {
      const ids: string[] = [];
      st.commit((d) => {
        for (const tc of [...(item.clips ?? [])].sort((a, b) => a.layer - b.layer)) {
          const { layer: _l, ...spec } = tc as TemplateClip & Record<string, unknown>;
          ids.push(addClip(d, { ...spec, start: snapFrame(p, st.time) + tc.start } as never).clip.id);
        }
      });
      st.select(ids);
    }
    void api(`/api/library/${item.id}/use`, { method: 'POST' }).catch(() => {});
  } catch (e) {
    fail(e);
  }
}

/** Выполнить сценарий в песочнице и применить возвращённые операции одним шагом отмены */
export async function runScript(code: string, params: Record<string, unknown>): Promise<{ count: number; ops: { op: string }[]; results: OpResult[] }> {
  const st = getState();
  const input = { ...describeProject(st.project, 'full'), playhead: Math.round(st.time * 1000) / 1000, selection: st.selection };
  const ops = await componentHost.script(code, input, params);
  if (!Array.isArray(ops)) throw new Error(tx('сценарий должен вернуть массив операций'));
  if (!ops.length) return { count: 0, ops: [], results: [] };
  const { project, results } = applyOps(getState().project, ops, st.library);
  getState().replace(project);
  return { count: ops.length, ops: ops as { op: string }[], results };
}

/** Озвучить текст: запись попадает в медиа, а со start — сразу на аудиодорожку */
export async function speakText(opts: { text: string; voice?: string; speed?: number; instructions?: string; name?: string; start?: number | null; allowDownload?: boolean }): Promise<Asset> {
  const pid = getState().project.id;
  const id = jobSeq++;
  useStore.setState({ imports: [...getState().imports, { id, name: tx('Озвучка: {0}', opts.text.slice(0, 30)), progress: 1, note: tx('синтез речи') }] });
  try {
    const asset = await api<Asset>(`/api/projects/${pid}/tts`, { body: { text: opts.text, voice: opts.voice, speed: opts.speed, instructions: opts.instructions, name: opts.name, allowDownload: opts.allowDownload } });
    registerAsset(asset);
    if (opts.start !== undefined && opts.start !== null) addAssetToTimeline(asset.id, { start: Math.max(0, opts.start) });
    return asset;
  } finally {
    useStore.setState({ imports: getState().imports.filter((j) => j.id !== id) });
  }
}

export { makeClip };
