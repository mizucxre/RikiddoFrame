// Настройки интерфейса, которые живут только на этом компьютере: внешний вид, превью, таймлайн, экспорт.
// Настройки, нужные серверу (AI, речь, ключи), хранятся на сервере — см. saveSettings в actions.ts.
import { create } from 'zustand';
import { useStore } from './state/store';

export type Overlay = 'off' | 'safe' | 'grid';
export type AccentId = 'turquoise' | 'azure' | 'aquamarine' | 'seafoam';
export type ExportQuality = 'high' | 'normal' | 'draft';

export interface Prefs {
  /** Масштаб всего интерфейса (только в настольной версии) */
  uiScale: number;
  accent: AccentId;
  /** Половинное разрешение превью — быстрее на слабых компьютерах */
  previewQuality: 'full' | 'half';
  overlay: Overlay;
  exportQuality: ExportQuality;
  exportGpu: boolean;
  /** Что показать при запуске: последний проект или список проектов */
  startup: 'last' | 'projects';
}

const KEY = 'rikiddo.prefs';
export const DEFAULT_PREFS: Prefs = { uiScale: 1, accent: 'turquoise', previewQuality: 'full', overlay: 'off', exportQuality: 'normal', exportGpu: true, startup: 'last' };

/** Морские акценты: всё остальное в интерфейсе — нейтрально-серое */
export const ACCENTS: Record<AccentId, { title: string; accent: string; accent2: string; ink: string }> = {
  turquoise: { title: 'Бирюза', accent: '#36c5be', accent2: '#3a9ad9', ink: '#062322' },
  azure: { title: 'Лазурь', accent: '#46a8ea', accent2: '#36c5be', ink: '#04192a' },
  aquamarine: { title: 'Аквамарин', accent: '#4fd0a4', accent2: '#2fb0c4', ink: '#04241a' },
  seafoam: { title: 'Морская пена', accent: '#8ad8cd', accent2: '#5bb6d6', ink: '#0b2422' },
};

function load(): Prefs {
  const base = { ...DEFAULT_PREFS };
  try {
    Object.assign(base, JSON.parse(localStorage.getItem(KEY) || '{}'));
    // старое место хранения разметки кадра
    const old = localStorage.getItem('rikiddo.overlay');
    if (old && !localStorage.getItem(KEY)) base.overlay = old as Overlay;
  } catch {
    /* хранилище недоступно — берём умолчания */
  }
  if (!(base.accent in ACCENTS)) base.accent = DEFAULT_PREFS.accent;
  return base;
}

export const usePrefs = create<Prefs>(load);

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  usePrefs.setState({ [key]: value } as Partial<Prefs>);
  persist();
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(usePrefs.getState()));
  } catch {
    /* не страшно */
  }
}

// ---------- переключатели, которые живут в основном хранилище редактора ----------

export function setSnap(on: boolean) {
  useStore.setState({ snap: on });
  localStorage.setItem('rikiddo.snap', on ? '1' : '0');
}

export function setSkim(on: boolean) {
  useStore.setState({ skim: on, hoverTime: null });
  localStorage.setItem('rikiddo.skim', on ? '1' : '0');
}

/** Сбросить локальные настройки интерфейса */
export function resetPrefs() {
  usePrefs.setState({ ...DEFAULT_PREFS });
  persist();
  setSnap(true);
  setSkim(true);
}

// ---------- внешний вид ----------

/** Документы, в которые нужно подставлять цвета: главное окно и вынесенные панели */
export const themedDocs = new Set<Document>();

export function themeCss(p: Prefs = usePrefs.getState()) {
  const a = ACCENTS[p.accent];
  return `:root{--accent:${a.accent};--accent-2:${a.accent2};--accent-ink:${a.ink};--accent-soft:color-mix(in srgb, ${a.accent} 14%, transparent);--liquid:linear-gradient(135deg, ${a.accent} 0%, ${a.accent2} 100%);}`;
}

export function applyTheme(doc: Document) {
  let el = doc.getElementById('rikiddo-theme') as HTMLStyleElement | null;
  if (!el) {
    el = doc.createElement('style');
    el.id = 'rikiddo-theme';
    doc.head.appendChild(el);
  }
  el.textContent = themeCss();
}

let lastZoom = 0;
function applyAll() {
  const p = usePrefs.getState();
  for (const d of themedDocs) applyTheme(d);
  if (p.uiScale !== lastZoom) {
    lastZoom = p.uiScale;
    void window.rikiddo?.setZoom?.(p.uiScale);
  }
}

export function initPrefs() {
  useStore.setState({ snap: localStorage.getItem('rikiddo.snap') !== '0' });
  themedDocs.add(document);
  applyAll();
  usePrefs.subscribe(applyAll);
}

