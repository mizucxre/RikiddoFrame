// Горячие клавиши. Обработчик один на все окна редактора, включая отцепленные панели.
import { getState, useStore } from './state/store';
import { copySelection, deleteSelection, duplicateSelection, jumpToEdge, paste, selectAll, splitAtPlayhead, stepFrames } from './actions';
import { engine } from './engine/engine';
import { projectDuration, snapFrame, uid } from './state/ops';

function isTyping(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  if (tag === 'INPUT') return (el as HTMLInputElement).type !== 'range';
  return tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export function onShortcut(e: KeyboardEvent) {
  const st = getState();
  if (st.dialog || st.capture || isTyping(e)) return;
  const mod = e.ctrlKey || e.metaKey;
  const code = e.code;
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
    // метка на плейхеде; повторное нажатие на том же месте убирает её
    const t = snapFrame(st.project, st.time);
    st.commit((d) => {
      const near = d.markers.find((m) => Math.abs(m.t - t) < 0.5 / d.fps);
      if (near) d.markers = d.markers.filter((m) => m !== near);
      else {
        d.markers.push({ id: uid('m'), t, label: '' });
        d.markers.sort((a, b) => a.t - b.t);
      }
    });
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
    useStore.setState({ zoom: Math.min(600, st.zoom * 1.3) });
  } else if (code === 'Minus' || code === 'NumpadSubtract') {
    useStore.setState({ zoom: Math.max(4, st.zoom / 1.3) });
  }
}
