// Мост между окном редактора и настольной оболочкой. Наружу отдаём только безопасные функции.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('rikiddo', {
  isDesktop: true,
  /** Список экранов и окон, которые можно записать */
  listSources: () => ipcRenderer.invoke('rikiddo:list-sources'),
  /** Выбрать источник для следующей записи экрана */
  selectSource: (id) => ipcRenderer.invoke('rikiddo:select-source', String(id)),
  /** Путь к перетащенному файлу на диске — чтобы не копировать большие исходники */
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  /** Масштаб интерфейса во всех окнах программы */
  setZoom: (factor) => ipcRenderer.invoke('rikiddo:set-zoom', Number(factor)),
  /** Команды окна из меню: закрыть, во весь экран, инструменты разработчика, перезагрузить */
  windowAction: (action) => ipcRenderer.invoke('rikiddo:window', String(action)),
});
