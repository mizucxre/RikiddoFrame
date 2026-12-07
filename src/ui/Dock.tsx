// Раскладка окна: панели можно вынести в отдельные окна (на второй монитор) и менять их размер.
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AppWindow, Film, PanelBottom, PanelLeft, PictureInPicture2, Sparkles, Undo2 } from 'lucide-react';
import { getState, saveLayout, useStore, type Layout, type PanelId } from '../state/store';
import { onShortcut } from '../shortcuts';
import { IconButton } from './kit';
import { tx } from '../i18n';

const PANELS: Record<PanelId, { title: string; w: number; h: number }> = {
  left: { title: tx('Медиа и свойства'), w: 420, h: 760 },
  preview: { title: tx('Превью'), w: 960, h: 640 },
  chat: { title: 'AI', w: 460, h: 760 },
  timeline: { title: tx('Таймлайн'), w: 1400, h: 420 },
};

const WINDOWS_KEY = 'rikiddo.windows';
interface Bounds { x: number; y: number; w: number; h: number }
interface WindowsState { open: Partial<Record<PanelId, boolean>>; bounds: Partial<Record<PanelId, Bounds>> }

function readWindows(): WindowsState {
  try {
    const v = JSON.parse(localStorage.getItem(WINDOWS_KEY) || '{}') as Partial<WindowsState>;
    return { open: v.open ?? {}, bounds: v.bounds ?? {} };
  } catch {
    return { open: {}, bounds: {} };
  }
}
function writeWindows(patch: (s: WindowsState) => void) {
  const s = readWindows();
  patch(s);
  try {
    localStorage.setItem(WINDOWS_KEY, JSON.stringify(s));
  } catch {
    /* хранилище недоступно */
  }
}

/** Какие панели были в отдельных окнах в прошлый раз (восстанавливаем только в настольной версии) */
export function rememberedPanels(): Record<PanelId, boolean> {
  const open = window.rikiddo ? readWindows().open : {};
  return { left: Boolean(open.left), preview: Boolean(open.preview), chat: Boolean(open.chat), timeline: Boolean(open.timeline) };
}

let closingApp = false;

export function setDetached(id: PanelId, value: boolean) {
  useStore.setState({ detached: { ...getState().detached, [id]: value } });
  // при закрытии всей программы окна не «возвращаются» — в следующий раз откроются там же
  if (!closingApp) writeWindows((s) => void (s.open[id] = value));
}

/** Содержимое панели, перенесённое в отдельное окно. Закрытие окна возвращает панель на место. */
function Detached({ id, children }: { id: PanelId; children: ReactNode }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const spec = PANELS[id];
    const b = readWindows().bounds[id];
    const place = b ? `,left=${b.x},top=${b.y},width=${b.w},height=${b.h}` : `,width=${spec.w},height=${spec.h}`;
    const win = window.open('', `rikiddo-${id}`, `popup=yes${place}`);
    if (!win) {
      getState().toast(tx('Браузер не дал открыть окно — разрешите всплывающие окна для этой страницы'), 'error');
      setDetached(id, false);
      return;
    }
    const doc = win.document;
    doc.title = `${spec.title} — RikiddoFrame`;
    doc.documentElement.lang = 'ru';
    for (const node of document.querySelectorAll('style, link[rel="stylesheet"], link[rel="icon"]')) doc.head.appendChild(node.cloneNode(true));
    doc.body.className = 'popout';
    const host = doc.createElement('div');
    host.className = `popout-root popout-${id}`;
    doc.body.appendChild(host);
    setRoot(host);

    const saveBounds = () => {
      if (win.closed || win.outerWidth < 120) return;
      writeWindows((s) => void (s.bounds[id] = { x: win.screenX, y: win.screenY, w: win.outerWidth, h: win.outerHeight }));
    };
    const timer = window.setInterval(saveBounds, 2000);
    const onClose = () => {
      saveBounds();
      setDetached(id, false);
    };
    const closeChild = () => {
      closingApp = true;
      saveBounds();
      win.close();
    };
    win.addEventListener('pagehide', onClose);
    win.addEventListener('keydown', onShortcut);
    window.addEventListener('pagehide', closeChild);
    return () => {
      clearInterval(timer);
      saveBounds();
      win.removeEventListener('pagehide', onClose);
      win.removeEventListener('keydown', onShortcut);
      window.removeEventListener('pagehide', closeChild);
      win.close();
    };
  }, [id]);
  return root ? createPortal(children, root) : null;
}

/** Панель: либо на своём месте в главном окне, либо в отдельном окне */
export function Panel({ id, children, placeholder }: { id: PanelId; children: ReactNode; placeholder?: boolean }) {
  const detached = useStore((s) => s.detached[id]);
  if (!detached) return <>{children}</>;
  return (
    <>
      {placeholder && (
        <div className="dock-placeholder">
          <AppWindow size={26} />
          <p>«{PANELS[id].title}{tx('» — в отдельном окне')}</p>
          <button type="button" className="btn" onClick={() => setDetached(id, false)}>{tx('Вернуть сюда')}</button>
        </div>
      )}
      <Detached id={id}>{children}</Detached>
    </>
  );
}

/** Кнопка на самой панели: вынести её в отдельное окно или вернуть обратно */
export function PopOutButton({ id }: { id: PanelId }) {
  const detached = useStore((s) => s.detached[id]);
  return (
    <IconButton
      className="popout-btn"
      title={detached ? tx('Вернуть панель в главное окно') : tx('Открыть панель в отдельном окне — можно перенести на другой монитор')}
      onClick={() => setDetached(id, !detached)}
    >
      {detached ? <Undo2 size={15} /> : <PictureInPicture2 size={15} />}
    </IconButton>
  );
}

const TOGGLES: { id: PanelId; icon: typeof Film }[] = [
  { id: 'left', icon: PanelLeft },
  { id: 'preview', icon: Film },
  { id: 'chat', icon: Sparkles },
  { id: 'timeline', icon: PanelBottom },
];

/** Кнопки в верхней панели: вынести панель в отдельное окно или вернуть */
export function PanelToggles() {
  const detached = useStore((s) => s.detached);
  return (
    <div className="panel-toggles" role="group" aria-label={tx('Отдельные окна')}>
      {TOGGLES.map((t) => (
        <IconButton
          key={t.id}
          title={detached[t.id] ? tx('Вернуть «{0}» в главное окно', PANELS[t.id].title) : tx('Вынести «{0}» в отдельное окно', PANELS[t.id].title)}
          active={detached[t.id]}
          onClick={() => setDetached(t.id, !detached[t.id])}
        >
          <t.icon size={15} />
        </IconButton>
      ))}
    </div>
  );
}

const LIMITS: Record<keyof Layout, [number, number]> = { leftW: [240, 560], chatW: [280, 640], tlH: [160, 640] };

/** Перетаскиваемая граница между панелями */
export function Splitter({ prop, dir, invert }: { prop: keyof Layout; dir: 'x' | 'y'; invert?: boolean }) {
  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const start = dir === 'x' ? e.clientX : e.clientY;
    const base = getState().layout[prop];
    const [min, max] = LIMITS[prop];
    const move = (ev: PointerEvent) => {
      const delta = ((dir === 'x' ? ev.clientX : ev.clientY) - start) * (invert ? -1 : 1);
      useStore.setState({ layout: { ...getState().layout, [prop]: Math.round(Math.min(max, Math.max(min, base + delta))) } });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      saveLayout(getState().layout);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return <div className={`splitter ${dir}`} onPointerDown={onDown} role="separator" aria-orientation={dir === 'x' ? 'vertical' : 'horizontal'} title={tx('Потяните, чтобы изменить размер')} />;
}
