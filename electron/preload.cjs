// Мост между окном редактора и настольной оболочкой. Наружу отдаём только три безопасные функции.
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
});
