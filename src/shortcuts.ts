// Горячие клавиши. Обработчик один на все окна редактора, включая отцепленные панели.
import { getState, useStore } from './state/store';
import { copySelection, deleteSelection, duplicateSelection, jumpToEdge, paste, selectAll, splitAtPlayhead, stepFrames } from './actions';
import { engine } from './engine/engine';
import { projectDuration } from './state/ops';
import { cutSelection, fitTimeline, importMediaFiles, openDialog, openSettings, saveProjectNow, toggleMarker, zoomTimeline } from './commands';

function isTyping(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  if (tag === 'INPUT') return (el as HTMLInputElement).type !== 'range';
  return tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export function onShortcut(e: KeyboardEvent) {
  const st = getState();
  if (st.dialog || st.capture) return;
  const mod = e.ctrlKey || e.metaKey;
  const code = e.code;
  // команды меню «Файл» и справка работают и во время набора текста
  if (mod && !e.altKey) {
    const fileCmd: Record<string, () => void> = {
      KeyN: () => openDialog('projects'),
      KeyO: () => openDialog('projects'),
      KeyS: () => void saveProjectNow(),
      KeyI: importMediaFiles,
      KeyE: () => openDialog('export'),
      KeyM: () => openDialog('export'),
      Comma: () => openSettings(),
    };
    const run = fileCmd[code];
    if (run && !e.shiftKey) {
      e.preventDefault();
      run();
      return;
    }
  }
  if (code === 'F1') {
    e.preventDefault();
    openSettings('keys');
    return;
  }
  if (isTyping(e)) return;
  if (mod && code === 'KeyZ') {
    e.preventDefault();
    e.shiftKey ? st.redo() : st.undo();
  } else if (mod && code === 'KeyY') {
    e.preventDefault();
    st.redo();
  } else if (mod && code === 'KeyC') {
    const view = (e.target as Element | null)?.ownerDocument?.defaultView ?? window;
    if (view.getSelection()?.toString()) return;
    e.preventDefault();
    copySelection();
  } else if (mod && code === 'KeyX') {
    const view = (e.target as Element | null)?.ownerDocument?.defaultView ?? window;
    if (view.getSelection()?.toString()) return;
    e.preventDefault();
    cutSelection();
  } else if (mod && code === 'KeyV') {
    e.preventDefault();
    paste();
  } else if (mod && code === 'KeyD') {
    e.preventDefault();
    duplicateSelection();
  } else if (mod && code === 'KeyA') {
    e.preventDefault();
    selectAll();
  } else if (mod && code === 'KeyB') {
    e.preventDefault();
    splitAtPlayhead();
  } else if (mod) {
    return;
  } else if (code === 'Space') {
    e.preventDefault();
    engine.toggle();
  } else if (code === 'Delete' || code === 'Backspace') {
    e.preventDefault();
    deleteSelection(e.shiftKey);
  } else if (code === 'KeyM') {
    toggleMarker();
  } else if (code === 'KeyZ' && e.shiftKey) {
    fitTimeline();
  } else if (code === 'KeyS') {
    splitAtPlayhead();
  } else if (code === 'KeyV') {
    useStore.setState({ tool: 'select' });
  } else if (code === 'KeyC') {
    useStore.setState({ tool: 'razor' });
  } else if (code === 'ArrowLeft') {
    e.preventDefault();
    stepFrames(e.shiftKey ? -10 : -1);
  } else if (code === 'ArrowRight') {
    e.preventDefault();
    stepFrames(e.shiftKey ? 10 : 1);
  } else if (code === 'ArrowUp') {
    e.preventDefault();
    jumpToEdge(-1);
  } else if (code === 'ArrowDown') {
    e.preventDefault();
    jumpToEdge(1);
  } else if (code === 'Home') {
    engine.seek(0);
  } else if (code === 'End') {
    engine.seek(projectDuration(st.project));
  } else if (code === 'Escape') {
    st.select([]);
    useStore.setState({ tool: 'select' });
  } else if (code === 'Equal' || code === 'NumpadAdd') {
    zoomTimeline(1.3);
  } else if (code === 'Minus' || code === 'NumpadSubtract') {
    zoomTimeline(1 / 1.3);
  }
}
