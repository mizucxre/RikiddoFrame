import { create } from 'zustand';
import { produce } from 'immer';
import type { ChatMessage, LibItem, Project, ProviderId, ProviderStatus } from '../types';
import { newProject, projectDuration } from './ops';
import { td } from '../i18n';

export type LeftTab = 'media' | 'text' | 'library' | 'props';
export type Tool = 'select' | 'razor';
export type PanelId = 'left' | 'preview' | 'chat' | 'timeline';
export interface Layout { leftW: number; chatW: number; tlH: number }

const LAYOUT_KEY = 'rikiddo.layout';
export const DEFAULT_LAYOUT: Layout = { leftW: 318, chatW: 384, tlH: 300 };
function loadLayout(): Layout {
  const base: Layout = { ...DEFAULT_LAYOUT };
  try {
    return { ...base, ...(JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}') as Partial<Layout>) };
  } catch {
    return base;
  }
}
export function saveLayout(layout: Layout) {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    /* хранилище недоступно — не страшно */
  }
}

const HISTORY_LIMIT = 200;

export interface Toast { id: number; text: string; kind: 'info' | 'error' | 'ok' }
/** Вариант монтажа, который предложил AI: снимок проекта */
export interface Variant { id: string; name: string; note: string; project: Project }
/** Набор вариантов одного запроса; base — состояние до вариантов, active — что сейчас показано */
export interface VariantSet { turn: string; base: Project; items: Variant[]; active: string | null }
export interface ImportJob { id: number; name: string; progress: number; note: string; key?: string }
export interface ProjectInfo { id: string; name: string; width: number; height: number; duration: number; clips: number; updatedAt: number }
export interface CaptureRequest {
  /** кто просит: пользователь или ИИ */
  by: 'user' | 'ai';
  mode: 'video' | 'image' | 'audio';
  sourceId?: string;
  sourceName?: string;
  duration: number;
  resolve: (r: { blob: Blob; name: string } | null) => void;
}

interface EditorState {
  project: Project;
  past: Project[];
  future: Project[];
  gestureBase: Project | null;
  /** Номер версии проекта: растёт при любом изменении — для автосохранения */
  revision: number;
  savedRevision: number;

  selection: string[];
  time: number;
  /** Момент под указателем мыши на таймлайне: превью показывает его, не трогая плейхед */
  hoverTime: number | null;
  /** Включён ли просмотр по наведению */
  skim: boolean;
  playing: boolean;
  zoom: number;
  snap: boolean;
  tool: Tool;
  leftTab: LeftTab;

  library: LibItem[];
  componentErrors: Record<string, string>;
  toasts: Toast[];
  imports: ImportJob[];
  projects: ProjectInfo[];
  ready: boolean;
  dialog: 'export' | 'projects' | 'voice' | 'style' | 'settings' | 'project' | null;
  /** Какой раздел открыть в окне настроек */
  settingsPage: string;
  /** Папка с данными программы (для «Показать папку») */
  dataDir: string;
  variants: VariantSet | null;
  capture: CaptureRequest | null;
  /** Панели, вынесенные в отдельные окна */
  detached: Record<PanelId, boolean>;
  layout: Layout;

  providers: ProviderStatus[];
  provider: ProviderId;
  model: string;
  chat: ChatMessage[];
  aiBusy: boolean;
  webAccess: boolean;

  loadProject: (p: Project) => void;
  commit: (fn: (draft: Project) => void) => void;
  replace: (next: Project) => void;
  gestureStart: () => void;
  gestureUpdate: (fn: (draft: Project) => void) => void;
  gestureEnd: () => void;
  undo: () => void;
  redo: () => void;
  select: (ids: string[], additive?: boolean) => void;
  setTime: (t: number) => void;
  set: (patch: Partial<EditorState>) => void;
  toast: (text: string, kind?: Toast['kind']) => void;
  setComponentError: (clipId: string, error: string | null) => void;
}

let toastSeq = 1;

export const useStore = create<EditorState>((set, get) => ({
  project: newProject(),
  past: [],
  future: [],
  gestureBase: null,
  revision: 0,
  savedRevision: 0,

  selection: [],
  time: 0,
  hoverTime: null,
  skim: localStorage.getItem('rikiddo.skim') !== '0',
  playing: false,
  zoom: 80,
  snap: true,
  tool: 'select',
  leftTab: 'media',

  library: [],
  componentErrors: {},
  toasts: [],
  imports: [],
  projects: [],
  ready: false,
  dialog: null,
  settingsPage: 'general',
  dataDir: '',
  variants: null,
  capture: null,
  detached: { left: false, preview: false, chat: false, timeline: false },
  layout: loadLayout(),

  providers: [],
  provider: 'claude',
  model: '',
  chat: [],
  aiBusy: false,
  webAccess: true,

  loadProject: (p) =>
    set({ project: p, past: [], future: [], selection: [], time: 0, playing: false, revision: 0, savedRevision: 0, componentErrors: {}, variants: null }),

  commit: (fn) => {
    const { project, past, revision } = get();
    const next = produce(project, fn);
    if (next === project) return;
    set({ project: next, past: [...past, project].slice(-HISTORY_LIMIT), future: [], revision: revision + 1 });
    pruneSelection();
  },

  replace: (next) => {
    const { project, past, revision } = get();
    if (next === project) return;
    set({ project: next, past: [...past, project].slice(-HISTORY_LIMIT), future: [], revision: revision + 1 });
    pruneSelection();
  },

  gestureStart: () => {
    if (!get().gestureBase) set({ gestureBase: get().project });
  },
  gestureUpdate: (fn) => {
    const { project, revision } = get();
    const next = produce(project, fn);
    if (next !== project) set({ project: next, revision: revision + 1 });
  },
  gestureEnd: () => {
    const { gestureBase, project, past } = get();
    if (!gestureBase) return;
    if (gestureBase !== project) set({ past: [...past, gestureBase].slice(-HISTORY_LIMIT), future: [], gestureBase: null });
    else set({ gestureBase: null });
  },

  undo: () => {
    const { past, project, future, revision } = get();
    if (!past.length) return;
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], revision: revision + 1 });
    pruneSelection();
  },
  redo: () => {
    const { past, project, future, revision } = get();
    if (!future.length) return;
    set({ project: future[0], past: [...past, project], future: future.slice(1), revision: revision + 1 });
    pruneSelection();
  },

  select: (ids, additive) => {
    if (!additive) return set({ selection: ids });
    const cur = new Set(get().selection);
    for (const id of ids) cur.has(id) ? cur.delete(id) : cur.add(id);
    set({ selection: [...cur] });
  },

  setTime: (t) => {
    set({ time: Math.min(Math.max(0, t), projectDuration(get().project) + 3600) });
  },

  set: (patch) => set(patch),

  toast: (text, kind = 'info') => {
    const id = toastSeq++;
    // сюда попадают и готовые сообщения сервера — переводим их на язык интерфейса
    set({ toasts: [...get().toasts, { id, text: td(text), kind }] });
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), kind === 'error' ? 7000 : 3500);
  },

  setComponentError: (clipId, error) => {
    const cur = get().componentErrors;
    if ((cur[clipId] ?? null) === error) return;
    const next = { ...cur };
    if (error) next[clipId] = error;
    else delete next[clipId];
    set({ componentErrors: next });
  },
}));

function pruneSelection() {
  const { selection, project } = useStore.getState();
  if (!selection.length) return;
  const alive = new Set(project.clips.map((c) => c.id));
  const next = selection.filter((id) => alive.has(id));
  if (next.length !== selection.length) useStore.setState({ selection: next });
}

export const getState = () => useStore.getState();
