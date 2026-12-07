// Строка заголовка окна: меню «Файл, Правка, Монтаж, AI, Вид, Окно, Справка», название проекта и экспорт.
// В настольной версии системный заголовок скрыт, а кнопки «свернуть / развернуть / закрыть» рисует Windows
// поверх правого края этой строки; пустые места строки служат для перетаскивания окна.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Download, LoaderCircle, Settings } from 'lucide-react';
import { getState, useStore, type PanelId } from '../state/store';
import { copySelection, deleteSelection, duplicateSelection, openProject, paste, saveSettings, selectAll, splitAtPlayhead } from '../actions';
import { engine } from '../engine/engine';
import { projectDuration } from '../state/ops';
import { newChat, stopChat } from '../ai/client';
import { setPref, setSkim, setSnap, usePrefs, type Overlay } from '../prefs';
import { setDetached } from './Dock';
import {
  addAudioTrack, addText, addVideoTrack, cutSelection, exitApp, fitTimeline, importMediaFiles, openCaptions, openDialog, openRepo, openSettings,
  recordScreen, recordVoice, resetLayout, revealDataDir, saveCoverFrame, saveProjectNow, toggleFullscreen, toggleMarker, zoomTimeline,
} from '../commands';
import { edit, gesture } from './kit';
import { tx, txc } from '../i18n';

export interface MenuItem {
  id: string;
  label: string;
  keys?: string;
  run?: () => void;
  disabled?: boolean;
  /** Галочка (переключатель) или точка (один из вариантов) */
  checked?: boolean;
  radio?: boolean;
  sub?: MenuEntry[];
}
export type MenuEntry = MenuItem | null;
export interface MenuDef { id: string; title: string; items: MenuEntry[] }

const PANEL_TITLES: Record<PanelId, string> = { left: tx('Медиа и свойства'), preview: tx('Превью'), chat: 'AI', timeline: tx('Таймлайн') };

function useMenus(): MenuDef[] {
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const hasSel = useStore((s) => s.selection.length > 0);
  const hasClips = useStore((s) => s.project.clips.length > 0);
  const tool = useStore((s) => s.tool);
  const snap = useStore((s) => s.snap);
  const skim = useStore((s) => s.skim);
  const web = useStore((s) => s.webAccess);
  const busy = useStore((s) => s.aiBusy);
  const detached = useStore((s) => s.detached);
  const projects = useStore((s) => s.projects);
  const currentId = useStore((s) => s.project.id);
  const overlay = usePrefs((p) => p.overlay);

  return useMemo(() => {
    const recent: MenuEntry[] = projects.filter((p) => p.id !== currentId).slice(0, 8).map((p) => ({ id: `recent-${p.id}`, label: p.name, run: () => void openProject(p.id) }));
    const overlayItem = (id: Overlay, label: string): MenuItem => ({ id: `overlay-${id}`, label, radio: true, checked: overlay === id, run: () => setPref('overlay', id) });
    const panel = (id: PanelId): MenuItem => ({ id: `detach-${id}`, label: tx('«{0}» в отдельном окне', PANEL_TITLES[id]), checked: detached[id], run: () => setDetached(id, !detached[id]) });
    const anyDetached = Object.values(detached).some(Boolean);
    return [
      {
        id: 'file',
        title: tx('Файл'),
        items: [
          { id: 'new', label: tx('Новый проект…'), keys: 'Ctrl+N', run: () => openDialog('projects') },
          { id: 'open', label: tx('Открыть проект…'), keys: 'Ctrl+O', run: () => openDialog('projects') },
          { id: 'recent', label: tx('Недавние проекты'), sub: recent.length ? recent : [{ id: 'recent-none', label: tx('Пока пусто'), disabled: true }] },
          { id: 'save', label: tx('Сохранить'), keys: 'Ctrl+S', run: () => void saveProjectNow() },
          null,
          { id: 'import', label: tx('Импорт медиа…'), keys: 'Ctrl+I', run: importMediaFiles },
          { id: 'export', label: tx('Экспорт видео…'), keys: 'Ctrl+E', run: () => openDialog('export') },
          { id: 'cover', label: tx('Сохранить кадр как обложку'), run: saveCoverFrame },
          null,
          { id: 'project', label: tx('Параметры проекта…'), run: () => openDialog('project') },
          { id: 'settings', label: tx('Настройки…'), keys: 'Ctrl+,', run: () => openSettings() },
          null,
          { id: 'exit', label: tx('Выход'), keys: 'Alt+F4', run: exitApp },
        ],
      },
      {
        id: 'edit',
        title: tx('Правка'),
        items: [
          { id: 'undo', label: txc('undo', 'Отменить'), keys: 'Ctrl+Z', disabled: !canUndo, run: () => getState().undo() },
          { id: 'redo', label: tx('Вернуть'), keys: 'Ctrl+Shift+Z', disabled: !canRedo, run: () => getState().redo() },
          null,
          { id: 'cut', label: tx('Вырезать'), keys: 'Ctrl+X', disabled: !hasSel, run: cutSelection },
          { id: 'copy', label: tx('Копировать'), keys: 'Ctrl+C', disabled: !hasSel, run: copySelection },
          { id: 'paste', label: tx('Вставить'), keys: 'Ctrl+V', run: paste },
          { id: 'duplicate', label: tx('Дублировать'), keys: 'Ctrl+D', disabled: !hasSel, run: duplicateSelection },
          { id: 'delete', label: tx('Удалить'), keys: 'Delete', disabled: !hasSel, run: () => deleteSelection(false) },
          { id: 'ripple', label: tx('Удалить и сомкнуть'), keys: 'Shift+Delete', disabled: !hasSel, run: () => deleteSelection(true) },
          null,
          { id: 'select-all', label: tx('Выделить всё'), keys: 'Ctrl+A', disabled: !hasClips, run: selectAll },
          { id: 'deselect', label: tx('Снять выделение'), keys: 'Esc', disabled: !hasSel, run: () => getState().select([]) },
        ],
      },
      {
        id: 'timeline',
        title: tx('Монтаж'),
        items: [
          { id: 'split', label: tx('Разрезать по плейхеду'), keys: 'S', run: splitAtPlayhead },
          { id: 'marker', label: tx('Поставить или убрать метку'), keys: 'M', run: toggleMarker },
          null,
          { id: 'tool-select', label: tx('Инструмент «Выделение»'), keys: 'V', radio: true, checked: tool === 'select', run: () => useStore.setState({ tool: 'select' }) },
          { id: 'tool-razor', label: tx('Инструмент «Лезвие»'), keys: 'C', radio: true, checked: tool === 'razor', run: () => useStore.setState({ tool: 'razor' }) },
          null,
          { id: 'add-text', label: tx('Добавить текст'), run: addText },
          { id: 'add-video-track', label: tx('Добавить видеодорожку'), run: addVideoTrack },
          { id: 'add-audio-track', label: tx('Добавить аудиодорожку'), run: addAudioTrack },
          null,
          { id: 'captions', label: tx('Субтитры по речи…'), run: openCaptions },
          { id: 'voice', label: tx('Озвучка текста…'), run: () => openDialog('voice') },
          { id: 'rec-screen', label: tx('Запись экрана…'), run: recordScreen },
          { id: 'rec-voice', label: tx('Запись голоса…'), run: recordVoice },
        ],
      },
      {
        id: 'ai',
        title: 'AI',
        items: [
          { id: 'new-chat', label: tx('Новый разговор'), disabled: busy, run: () => void newChat() },
          { id: 'stop', label: tx('Остановить ответ'), disabled: !busy, run: stopChat },
          null,
          {
            id: 'web',
            label: tx('Доступ в интернет'),
            checked: web,
            run: () => {
              useStore.setState({ webAccess: !web });
              saveSettings({ webAccess: !web });
            },
          },
          { id: 'style', label: tx('Мой стиль…'), run: () => openDialog('style') },
          null,
          { id: 'ai-settings', label: tx('Аккаунт и модель…'), run: () => openSettings('ai') },
        ],
      },
      {
        id: 'view',
        title: txc('menu', 'Вид'),
        items: [
          { id: 'play', label: tx('Пуск / пауза'), keys: tx('Пробел'), run: () => engine.toggle() },
          { id: 'to-start', label: tx('В начало'), keys: 'Home', run: () => engine.seek(0) },
          { id: 'to-end', label: tx('В конец'), keys: 'End', run: () => engine.seek(projectDuration(getState().project)) },
          null,
          { id: 'zoom-in', label: tx('Крупнее'), keys: '=', run: () => zoomTimeline(1.3) },
          { id: 'zoom-out', label: tx('Мельче'), keys: '−', run: () => zoomTimeline(1 / 1.3) },
          { id: 'zoom-fit', label: tx('Весь проект на таймлайне'), keys: 'Shift+Z', run: fitTimeline },
          null,
          { id: 'snap', label: tx('Прилипание'), checked: snap, run: () => setSnap(!snap) },
          { id: 'skim', label: tx('Просмотр по наведению'), checked: skim, run: () => setSkim(!skim) },
          {
            id: 'overlay',
            label: tx('Разметка кадра'),
            sub: [overlayItem('off', tx('Без разметки')), overlayItem('safe', tx('Безопасные зоны')), overlayItem('grid', tx('Сетка третей'))],
          },
          null,
          { id: 'fullscreen', label: tx('Во весь экран'), keys: 'F11', run: toggleFullscreen },
        ],
      },
      {
        id: 'window',
        title: tx('Окно'),
        items: [
          panel('left'),
          panel('preview'),
          panel('chat'),
          panel('timeline'),
          null,
          {
            id: 'dock-all',
            label: tx('Вернуть все панели в главное окно'),
            disabled: !anyDetached,
            run: () => (Object.keys(detached) as PanelId[]).forEach((id) => detached[id] && setDetached(id, false)),
          },
          { id: 'reset-layout', label: tx('Сбросить размеры панелей'), run: resetLayout },
        ],
      },
      {
        id: 'help',
        title: tx('Справка'),
        items: [
          { id: 'keys', label: tx('Горячие клавиши'), keys: 'F1', run: () => openSettings('keys') },
          { id: 'data', label: tx('Папка с данными'), run: revealDataDir },
          { id: 'repo', label: tx('Страница проекта на GitHub'), run: openRepo },
          null,
          { id: 'about', label: tx('О программе'), run: () => openSettings('about') },
        ],
      },
    ];
  }, [canUndo, canRedo, hasSel, hasClips, tool, snap, skim, web, busy, detached, projects, currentId, overlay]);
}

const usable = (e: MenuEntry): e is MenuItem => Boolean(e && !e.disabled);

function nextIndex(items: MenuEntry[], from: number, dir: 1 | -1) {
  if (!items.some(usable)) return -1;
  let i = from;
  for (let n = 0; n < items.length; n++) {
    i = (i + dir + items.length) % items.length;
    if (usable(items[i])) return i;
  }
  return -1;
}

/** Выпадающий список пунктов; подменю открывается сбоку */
function MenuList(props: { items: MenuEntry[]; active: number; subOpen: boolean; subActive: number; onHover: (i: number) => void; onSubHover: (i: number) => void; onRun: (item: MenuItem) => void; nested?: boolean }) {
  return (
    <div className={`menu-pop${props.nested ? ' nested' : ''}`} role="menu">
      {props.items.map((it, i) =>
        it === null ? (
          <div key={`sep${i}`} className="menu-sep" role="separator" />
        ) : (
          <div key={it.id} className="menu-row">
            <button
              type="button"
              role={it.radio ? 'menuitemradio' : it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
              aria-checked={it.checked === undefined ? undefined : it.checked}
              aria-haspopup={it.sub ? 'menu' : undefined}
              data-item={it.id}
              className={`menu-cmd${i === props.active ? ' active' : ''}`}
              disabled={it.disabled}
              tabIndex={-1}
              onMouseEnter={() => props.onHover(i)}
              onClick={() => !it.sub && props.onRun(it)}
            >
              <span className="menu-mark">{it.checked ? it.radio ? <i className="menu-dot" /> : <Check size={13} /> : null}</span>
              <span className="menu-label">{it.label}</span>
              {it.keys && <kbd className="menu-keys">{it.keys}</kbd>}
              {it.sub && <ChevronRight size={13} className="menu-sub-arrow" />}
            </button>
            {it.sub && i === props.active && props.subOpen && (
              <MenuList items={it.sub} active={props.subActive} subOpen={false} subActive={-1} onHover={props.onSubHover} onSubHover={() => {}} onRun={props.onRun} nested />
            )}
          </div>
        ),
      )}
    </div>
  );
}

function MenuBar({ menus }: { menus: MenuDef[] }) {
  const [open, setOpen] = useState<number>(-1);
  const [active, setActive] = useState(-1);
  const [subOpen, setSubOpen] = useState(false);
  const [subActive, setSubActive] = useState(-1);
  /** Меню выбрано с клавиатуры (Alt): подчёркиваем буквы */
  const [keyboard, setKeyboard] = useState(false);
  const [focused, setFocused] = useState(-1);
  const barRef = useRef<HTMLDivElement>(null);
  const titles = useRef<(HTMLButtonElement | null)[]>([]);
  const state = useRef({ open, active, subOpen, subActive, focused, keyboard, menus });
  state.current = { open, active, subOpen, subActive, focused, keyboard, menus };

  const close = () => {
    setOpen(-1);
    setActive(-1);
    setSubOpen(false);
    setSubActive(-1);
    setKeyboard(false);
    setFocused(-1);
    if (barRef.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  };
  const openMenu = (i: number, viaKeys = false) => {
    setOpen(i);
    setFocused(i);
    setSubOpen(false);
    setSubActive(-1);
    setActive(viaKeys ? nextIndex(state.current.menus[i].items, -1, 1) : -1);
    titles.current[i]?.focus();
  };
  const run = (item: MenuItem) => {
    if (item.disabled || item.sub) return;
    close();
    // действие — после закрытия меню, чтобы открытое им окно получило фокус
    setTimeout(() => item.run?.(), 0);
  };

  // клик мимо меню и уход из окна закрывают его
  useEffect(() => {
    if (open < 0 && focused < 0) return;
    const onDown = (e: PointerEvent) => {
      if (!barRef.current?.contains(e.target as Node)) close();
    };
    const onBlur = () => close();
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [open, focused]);

  // клавиатура: Alt — в меню, Alt+буква — открыть меню, стрелки, Enter, Esc
  useEffect(() => {
    let altAlone = false;
    const onKeyDown = (e: KeyboardEvent) => {
      const s = state.current;
      if (e.key === 'Alt') {
        altAlone = !e.repeat;
        return;
      }
      altAlone = false;
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1 && !getState().dialog) {
        const i = s.menus.findIndex((m) => m.title[0].toLowerCase() === e.key.toLowerCase());
        if (i >= 0) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setKeyboard(true);
          openMenu(i, true);
        }
        return;
      }
      if (s.open < 0 && s.focused < 0) return;
      const items = s.open >= 0 ? s.menus[s.open].items : [];
      const cur = s.active >= 0 ? items[s.active] : null;
      const sub = cur?.sub ?? null;
      const n = s.menus.length;
      let handled = true;
      if (e.key === 'Escape') {
        if (s.subOpen) setSubOpen(false);
        else close();
      } else if (s.open < 0) {
        // строка меню в фокусе, но ничего не раскрыто
        if (e.key === 'ArrowRight') setFocused((s.focused + 1) % n);
        else if (e.key === 'ArrowLeft') setFocused((s.focused - 1 + n) % n);
        else if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') openMenu(s.focused, true);
        else handled = false;
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        if (s.subOpen && sub) setSubActive(nextIndex(sub, s.subActive, dir));
        else setActive(nextIndex(items, s.active, dir));
      } else if (e.key === 'ArrowRight') {
        if (sub && !s.subOpen) {
          setSubOpen(true);
          setSubActive(nextIndex(sub, -1, 1));
        } else openMenu((s.open + 1) % n, true);
      } else if (e.key === 'ArrowLeft') {
        if (s.subOpen) setSubOpen(false);
        else openMenu((s.open - 1 + n) % n, true);
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (s.subOpen && sub) {
          const it = sub[s.subActive];
          if (it) run(it);
        } else if (sub) {
          setSubOpen(true);
          setSubActive(nextIndex(sub, -1, 1));
        } else if (cur) run(cur);
      } else if (e.key === 'Tab') {
        close();
        handled = false;
      } else handled = e.key.length === 1 && !e.ctrlKey; // буквы не уходят в горячие клавиши редактора
      if (handled) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== 'Alt' || !altAlone) return;
      altAlone = false;
      e.preventDefault();
      const s = state.current;
      if (getState().dialog) return;
      if (s.open >= 0 || s.focused >= 0) close();
      else {
        setKeyboard(true);
        setFocused(0);
        titles.current[0]?.focus();
      }
    };
    const onMouseDown = () => (altAlone = false);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('mousedown', onMouseDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('mousedown', onMouseDown, true);
    };
  }, []);

  useEffect(() => {
    if (focused >= 0) titles.current[focused]?.focus();
  }, [focused]);

  return (
    <div className={`menubar${keyboard ? ' keys' : ''}`} role="menubar" ref={barRef}>
      {menus.map((m, i) => (
        <div key={m.id} className="menubar-item">
          <button
            type="button"
            ref={(el) => void (titles.current[i] = el)}
            className={`menubar-title${open === i ? ' open' : ''}${focused === i && open < 0 ? ' focus' : ''}`}
            data-menu={m.id}
            aria-haspopup="menu"
            aria-expanded={open === i}
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => (open === i ? close() : openMenu(i))}
            onMouseEnter={() => open >= 0 && open !== i && openMenu(i)}
          >
            <span className="mnemonic">{m.title[0]}</span>
            {m.title.slice(1)}
          </button>
          {open === i && (
            <MenuList
              items={m.items}
              active={active}
              subOpen={subOpen}
              subActive={subActive}
              onHover={(j) => {
                setActive(j);
                const it = m.items[j];
                setSubOpen(Boolean(it?.sub && !it.disabled));
                setSubActive(-1);
              }}
              onSubHover={setSubActive}
              onRun={run}
            />
          )}
        </div>
      ))}
    </div>
  );
}

export function TitleBar() {
  const menus = useMenus();
  const name = useStore((s) => s.project.name);
  const saved = useStore((s) => s.revision === s.savedRevision);
  return (
    <header className={`titlebar${window.rikiddo ? ' desktop' : ''}`}>
      <span className="tb-logo" aria-hidden="true" />
      <MenuBar menus={menus} />
      <div className="tb-center">
        <span className="tb-project">
          <input
            className="project-name"
            value={name}
            aria-label={tx('Название проекта')}
            title={tx('Название проекта — нажмите, чтобы переименовать')}
            spellCheck={false}
            size={Math.max(6, Math.min(40, name.length + 1))}
            onFocus={gesture.start}
            onBlur={gesture.end}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && e.currentTarget.blur()}
            onChange={(e) => edit((d) => void (d.name = e.target.value))}
          />
          <span className={`save-state${saved ? ' ok' : ''}`} title={saved ? tx('Все изменения сохранены') : tx('Сохраняю…')}>
            {saved ? <Check size={12} /> : <LoaderCircle size={12} className="spin" />}
          </span>
        </span>
      </div>
      <div className="tb-right">
        <button type="button" className="tb-icon" title={tx('Настройки (Ctrl+,)')} aria-label={tx('Настройки')} onClick={() => openSettings()}>
          <Settings size={15} />
        </button>
        <button type="button" className="btn primary tb-export" onClick={() => openDialog('export')} title={tx('Экспорт видео (Ctrl+E)')}>
          <Download size={14} /> {tx('Экспорт')}
        </button>
      </div>
    </header>
  );
}
