// Команды редактора: одни и те же действия вызываются из меню окна и горячими клавишами.
import { getState, saveLayout, useStore, DEFAULT_LAYOUT } from './state/store';
import { addTextClip, copySelection, deleteSelection, flushSave, importFiles } from './actions';
import { addTrack, snapFrame, uid } from './state/ops';
import { requestCapture } from './capture';
import { saveCover } from './features';
import { api } from './api';
import { tx, txc } from './i18n';

const fail = (e: unknown) => getState().toast((e as Error).message || String(e), 'error');

export const REPO_URL = 'https://github.com/mizucxre/RikiddoFrame';

export function openSettings(page = 'general') {
  useStore.setState({ dialog: 'settings', settingsPage: page });
}

export function openDialog(dialog: 'export' | 'projects' | 'voice' | 'style' | 'project') {
  useStore.setState({ dialog });
}

export async function saveProjectNow() {
  await flushSave();
  getState().toast(tx('Проект сохранён'), 'ok');
}

/** Выбрать файлы на диске и добавить их в медиа проекта */
export function importMediaFiles() {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'video/*,audio/*,image/*,.mkv,.mov,.avi,.webm,.flac,.heic';
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    if (files.length) {
      useStore.setState({ leftTab: 'media' });
      void importFiles(files).catch(fail);
    }
  };
  input.click();
}

export function cutSelection() {
  if (!getState().selection.length) return;
  copySelection();
  deleteSelection(false);
}

/** Метка на плейхеде; повторное нажатие на том же месте убирает её */
export function toggleMarker() {
  const st = getState();
  const t = snapFrame(st.project, st.time);
  st.commit((d) => {
    const near = d.markers.find((m) => Math.abs(m.t - t) < 0.5 / d.fps);
    if (near) d.markers = d.markers.filter((m) => m !== near);
    else {
      d.markers.push({ id: uid('m'), t, label: '' });
      d.markers.sort((a, b) => a.t - b.t);
    }
  });
}

export const addVideoTrack = () => getState().commit((d) => void addTrack(d, 'video'));
export const addAudioTrack = () => getState().commit((d) => void addTrack(d, 'audio'));
export const addText = () => addTextClip();

export const zoomTimeline = (k: number) => useStore.setState({ zoom: Math.min(600, Math.max(4, getState().zoom * k)) });
/** Весь проект на ширину таймлайна — сам таймлайн знает свою ширину */
export const fitTimeline = () => window.dispatchEvent(new Event('rikiddo:fit-timeline'));

export const recordScreen = () => void requestCapture({ by: 'user', mode: 'video', duration: 30 }).catch(fail);
export const recordVoice = () => void requestCapture({ by: 'user', mode: 'audio', duration: 120 }).catch(fail);
/** Субтитры по речи живут во вкладке «Текст» */
export const openCaptions = () => useStore.setState({ leftTab: 'text' });

export function saveCoverFrame() {
  void saveCover()
    .then((r) => {
      getState().toast(tx('Кадр сохранён: {0}', r.file), 'ok');
      void api('/api/reveal', { body: { file: r.file } }).catch(() => {});
    })
    .catch(fail);
}

export function resetLayout() {
  useStore.setState({ layout: { ...DEFAULT_LAYOUT } });
  saveLayout(DEFAULT_LAYOUT);
}

export function toggleFullscreen() {
  if (window.rikiddo?.windowAction) void window.rikiddo.windowAction('fullscreen');
  else if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen().catch(() => {});
}

export function exitApp() {
  if (window.rikiddo?.windowAction) void window.rikiddo.windowAction('close');
  else window.close();
}

export const revealDataDir = () => void api('/api/reveal', { body: { dir: 'data' } }).catch(fail);
export const openRepo = () => void window.open(REPO_URL, '_blank', 'noopener');

/** Справочник горячих клавиш для окна настроек */
export const SHORTCUT_GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: tx('Файл'),
    items: [
      [tx('Новый проект'), 'Ctrl+N'],
      [tx('Открыть проект'), 'Ctrl+O'],
      [tx('Сохранить'), 'Ctrl+S'],
      [tx('Импорт медиа'), 'Ctrl+I'],
      [tx('Экспорт видео'), 'Ctrl+E / Ctrl+M'],
      [tx('Настройки'), 'Ctrl+,'],
    ],
  },
  {
    title: tx('Правка'),
    items: [
      [txc('undo', 'Отменить'), 'Ctrl+Z'],
      [tx('Вернуть'), 'Ctrl+Shift+Z / Ctrl+Y'],
      [tx('Вырезать'), 'Ctrl+X'],
      [tx('Копировать'), 'Ctrl+C'],
      [tx('Вставить'), 'Ctrl+V'],
      [tx('Дублировать'), 'Ctrl+D'],
      [tx('Удалить'), 'Delete'],
      [tx('Удалить и сомкнуть'), 'Shift+Delete'],
      [tx('Выделить всё'), 'Ctrl+A'],
      [tx('Снять выделение'), 'Esc'],
    ],
  },
  {
    title: tx('Монтаж'),
    items: [
      [tx('Разрезать по плейхеду'), 'S / Ctrl+B'],
      [tx('Поставить или убрать метку'), 'M'],
      [tx('Инструмент «Выделение»'), 'V'],
      [tx('Инструмент «Лезвие»'), 'C'],
    ],
  },
  {
    title: tx('Вид и воспроизведение'),
    items: [
      [tx('Пуск / пауза'), tx('Пробел')],
      [tx('Кадр назад / вперёд'), '← / →'],
      [tx('На 10 кадров'), 'Shift+← / Shift+→'],
      [tx('К предыдущему / следующему стыку'), '↑ / ↓'],
      [tx('В начало / в конец'), 'Home / End'],
      [tx('Крупнее / мельче таймлайн'), '= / −'],
      [tx('Весь проект на таймлайне'), 'Shift+Z'],
      [tx('Во весь экран'), 'F11'],
    ],
  },
  {
    title: tx('Меню и справка'),
    items: [
      [tx('Перейти в меню'), 'Alt'],
      [tx('Открыть меню по букве'), tx('Alt + подчёркнутая буква')],
      [tx('Горячие клавиши'), 'F1'],
    ],
  },
];
