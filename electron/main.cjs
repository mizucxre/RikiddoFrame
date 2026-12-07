// Настольная оболочка RikiddoFrame: поднимает локальный сервер и открывает окно редактора.
const { app, BrowserWindow, Menu, desktopCapturer, ipcMain, session, shell, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const ICON = path.join(ROOT, 'dist', 'icon.png');
const BG = '#1b1b1b';
// своя строка заголовка с меню: системные кнопки окна рисуются поверх неё
const TITLE_H = 36;
const TITLE_BG = '#1f1f1f';
let zoom = 1;

// в установленной версии данные живут в профиле пользователя, а не рядом с программой
if (app.isPackaged && !process.env.RIKIDDO_DATA) process.env.RIKIDDO_DATA = path.join(app.getPath('userData'), 'data');

let mainWindow = null;
let server = null;
let pendingSource = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(start).catch((e) => {
    dialog.showErrorBox(/^ru/i.test(app.getLocale()) ? 'RikiddoFrame не запустился' : 'RikiddoFrame failed to start', String(e?.stack || e));
    app.quit();
  });
}

async function startServer() {
  const { startServer: run } = await import(pathToFileURL(path.join(ROOT, 'server', 'index.mjs')).href);
  const dev = !fs.existsSync(path.join(ROOT, 'dist', 'index.html'));
  let lastError = null;
  for (let port = 5177; port < 5197; port++) {
    try {
      return await run({ port, dev });
    } catch (e) {
      lastError = e;
      if (e?.code !== 'EADDRINUSE') throw e;
    }
  }
  throw lastError ?? new Error('нет свободного порта');
}

async function start() {
  Menu.setApplicationMenu(null);
  server = await startServer();
  const origin = server.address;

  ipcMain.handle('rikiddo:list-sources', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
    return sources.map((s) => ({ id: s.id, name: s.name, kind: s.id.startsWith('screen') ? 'screen' : 'window' }));
  });
  ipcMain.handle('rikiddo:select-source', (_e, id) => {
    pendingSource = id;
  });
  // масштаб интерфейса: одинаковый во всех окнах программы, полоса кнопок окна растёт вместе с ним
  ipcMain.handle('rikiddo:set-zoom', (_e, value) => {
    const f = Number(value);
    if (!Number.isFinite(f) || f < 0.5 || f > 2) return;
    zoom = f;
    for (const w of BrowserWindow.getAllWindows()) w.webContents.setZoomFactor(zoom);
    try {
      mainWindow?.setTitleBarOverlay({ height: Math.round(TITLE_H * zoom) });
    } catch {
      /* не Windows — полосы нет */
    }
  });
  ipcMain.handle('rikiddo:window', (e, action) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return;
    if (action === 'close') win.close();
    else if (action === 'fullscreen') win.setFullScreen(!win.isFullScreen());
    else if (action === 'devtools') win.webContents.toggleDevTools();
    else if (action === 'reload') win.webContents.reload();
  });

  // запись экрана: источник выбирает редактор (после подтверждения человеком), системный диалог не нужен
  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        if (!request.frame || new URL(request.frame.url).origin !== new URL(origin).origin) return callback({});
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
        const source = sources.find((s) => s.id === pendingSource) ?? sources.find((s) => s.id.startsWith('screen'));
        pendingSource = null;
        callback(source ? { video: source } : {});
      } catch {
        callback({});
      }
    },
    { useSystemPicker: false },
  );
  // доступ к экрану и прочим устройствам — только нашей странице
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    let ok = false;
    try {
      ok = new URL(wc.getURL()).origin === new URL(origin).origin && ['media', 'display-capture', 'clipboard-sanitized-write', 'fullscreen'].includes(permission);
    } catch {
      ok = false;
    }
    cb(ok);
  });

  mainWindow = new BrowserWindow({
    width: 1560,
    height: 960,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: BG,
    title: 'RikiddoFrame',
    // вместо системного заголовка — своя строка с меню «Файл, Правка, Вид…», как в профессиональных редакторах
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: TITLE_BG, symbolColor: '#c8c8c8', height: TITLE_H },
    icon: fs.existsSync(ICON) ? ICON : undefined,
    show: false,
    // backgroundThrottling выключен: превью и экспорт не должны замирать, когда окно перекрыто другим
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  mainWindow.once('ready-to-show', () => {
    if (process.env.RIKIDDO_SHOT) {
      // самопроверка не должна выскакивать поверх чужой работы: окно — за краем экрана и без фокуса
      mainWindow.setPosition(-4000, -4000);
      mainWindow.showInactive();
    } else {
      mainWindow.show();
    }
  });

  const wireWindow = (win) => {
    win.webContents.setWindowOpenHandler(({ url }) => {
      // отцепленные панели — пустые дочерние окна той же страницы
      if (url === 'about:blank' || url === '') {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            backgroundColor: BG,
            autoHideMenuBar: true,
            icon: fs.existsSync(ICON) ? ICON : undefined,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
          },
        };
      }
      if (/^https?:\/\//i.test(url) && !url.startsWith(origin)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith(origin)) {
        e.preventDefault();
        if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
      }
    });
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F12') win.webContents.toggleDevTools();
      else if (input.key === 'F11') win.setFullScreen(!win.isFullScreen());
    });
  };
  wireWindow(mainWindow);
  app.on('browser-window-created', (_e, win) => {
    if (win !== mainWindow) win.setMenuBarVisibility(false);
    win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(zoom));
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    for (const w of BrowserWindow.getAllWindows()) w.destroy();
  });
  await mainWindow.loadURL(origin);
  if (process.env.RIKIDDO_SHOT) void selfTest(process.env.RIKIDDO_SHOT);
}

/** Самопроверка для разработки: снимает главное окно и отцепленную панель в файлы и выходит */
async function selfTest(dir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (win, name) => fs.writeFileSync(path.join(dir, name), (await win.webContents.capturePage()).toPNG());
  const report = {};
  try {
    fs.mkdirSync(dir, { recursive: true });
    await wait(4500);
    await shot(mainWindow, 'main.png');
    // сколько отдельных окон панелей открылось само — по памяти о прошлом запуске
    report.restored = BrowserWindow.getAllWindows().length - 1;
    if (process.env.RIKIDDO_STT) {
      // проверка распознавания речи внутри упакованной программы
      report.stt = await mainWindow.webContents.executeJavaScript(
        `(async () => {
          const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
          const boot = await (await fetch('/api/boot')).json();
          const pid = boot.projects[0].id;
          const a = await post('/api/projects/' + pid + '/media/link', { path: ${JSON.stringify(process.env.RIKIDDO_STT)} });
          if (!a.id) return { error: 'link: ' + JSON.stringify(a) };
          const r = await post('/api/projects/' + pid + '/transcribe', { assetId: a.id, language: 'english', quality: 'fast' });
          return r.words ? { words: r.words.length, text: String(r.text).slice(0, 60) } : r;
        })()`,
        true,
      );
      fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
      app.quit();
      return;
    }
    if (process.env.RIKIDDO_TRACK) {
      // проверка поиска человека в кадре (автокадр) внутри упакованной программы
      report.track = await mainWindow.webContents.executeJavaScript(
        `(async () => {
          const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
          const boot = await (await fetch('/api/boot')).json();
          const pid = boot.projects[0].id;
          const a = await post('/api/projects/' + pid + '/media/link', { path: ${JSON.stringify(process.env.RIKIDDO_TRACK)} });
          if (!a.id) return { error: 'link: ' + JSON.stringify(a) };
          const r = await post('/api/projects/' + pid + '/track', { assetId: a.id });
          const c = await post('/api/projects/' + pid + '/clean', { assetId: a.id, strength: 'medium' });
          return r.samples ? { samples: r.samples.length, found: r.found, first: r.samples[0], clean: c.id ? { noise: c.noise, dur: c.duration } : c } : r;
        })()`,
        true,
      );
      fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
      app.quit();
      return;
    }
    if (process.env.RIKIDDO_PROMPT) {
      // проверка чата: печатаем запрос в поле ввода и отправляем, как это сделал бы человек
      report.sent = await mainWindow.webContents.executeJavaScript(
        `(() => {
          const ta = document.querySelector('.composer-box textarea');
          if (!ta || ta.disabled) return false;
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(process.env.RIKIDDO_PROMPT)});
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          setTimeout(() => ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), 300);
          return true;
        })()`,
        true,
      );
      await wait(Number(process.env.RIKIDDO_WAIT) || 30000);
      report.chat = await mainWindow.webContents.executeJavaScript(`(document.querySelector('.chat-list')?.innerText || '').slice(0, 800)`, true);
      await shot(mainWindow, 'chat.png');
      fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
      app.quit();
      return;
    }
    report.bridge = await mainWindow.webContents.executeJavaScript('window.rikiddo ? window.rikiddo.listSources().then((s) => s.length) : -1', true);
    report.providers = await mainWindow.webContents.executeJavaScript("fetch('/api/ai/providers').then((r) => r.json()).then((l) => l.map((p) => p.id + (p.available ? '' : ' (недоступен)') + ': ' + p.models.length))", true);
    // строка заголовка: место под системные кнопки окна, меню «Файл» и окно настроек
    report.titlebar = await mainWindow.webContents.executeJavaScript(
      `(() => {
        const bar = document.querySelector('.titlebar');
        const r = navigator.windowControlsOverlay?.getTitlebarAreaRect?.();
        return { padRight: bar && getComputedStyle(bar).paddingRight, overlay: Boolean(navigator.windowControlsOverlay?.visible), area: r && { x: r.x, w: r.width, h: r.height }, width: innerWidth };
      })()`,
      true,
    );
    await mainWindow.webContents.executeJavaScript(`document.querySelector('[data-menu="file"]')?.click()`, true);
    await wait(500);
    await shot(mainWindow, 'menu.png');
    await mainWindow.webContents.executeJavaScript(`document.querySelector('.menu-pop [data-item="settings"]')?.click()`, true);
    await wait(1200);
    await shot(mainWindow, 'settings.png');
    await mainWindow.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`, true);
    await wait(400);
    // выносим таймлайн в отдельное окно так же, как это делает кнопка
    report.detachClicked = await mainWindow.webContents.executeJavaScript(
      `(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const menu = [...document.querySelectorAll('.menubar-title')].find((b) => b.dataset.menu === 'window');
        if (!menu) return false;
        menu.click();
        await wait(300);
        const item = document.querySelector('.menu-pop [data-item="detach-timeline"]');
        if (item) item.click();
        return Boolean(item);
      })()`,
      true,
    );
    await wait(2500);
    const others = BrowserWindow.getAllWindows().filter((w) => w !== mainWindow);
    report.windows = others.length;
    await shot(mainWindow, 'main-detached.png');
    if (others[0]) {
      report.childTitle = others[0].getTitle();
      await shot(others[0], 'timeline-window.png');
    }
  } catch (e) {
    report.error = String(e?.stack || e);
  }
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  // закрываем так же, как это делает человек: главное окно, а за ним всё остальное
  mainWindow.close();
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  void server?.close?.();
});
