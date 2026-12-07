// Локальный сервер RikiddoFrame: раздаёт интерфейс и медиа, хранит проекты, запускает ffmpeg и ИИ.
// Слушает только 127.0.0.1 и не принимает запросы с чужих сайтов.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { APP_ROOT, DATA_DIR, patchSettings, projectDir, readSettings, readStyle, safeId, writeStyle } from './paths.mjs';
import * as media from './media.mjs';
import * as storage from './storage.mjs';
import * as exporter from './export.mjs';
import * as ai from './ai/index.mjs';
import * as tts from './tts.mjs';
import * as stt from './stt.mjs';
import * as audio from './audio.mjs';
import * as stock from './stock.mjs';
import * as vision from './vision.mjs';
import * as image from './image.mjs';
import * as sfx from './sfx.mjs';

const json = (res, status, body) => {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(data);
};

function readBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('слишком большой запрос'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('некорректный JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export async function startServer({ port = 5177, dev = false } = {}) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  /** Запросы из браузера принимаем только со своей же страницы */
  const trusted = (req) => {
    if (!hosts.has(req.headers.host)) return false;
    const origin = req.headers.origin;
    if (origin && !origins.has(origin)) return false;
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return false;
    return true;
  };

  const sockets = new Set();
  const broadcast = (msg) => {
    const data = JSON.stringify(msg);
    for (const ws of sockets) if (ws.readyState === 1) ws.send(data);
  };
  media.onAssetUpdate((pid, asset) => broadcast({ type: 'asset', pid, asset }));
  stt.onSttNote((key, text) => broadcast({ type: 'note', key, text }));
  vision.onVisionNote((key, text) => broadcast({ type: 'note', key, text }));

  let vite = null;
  const server = http.createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      const status = e?.status || 500;
      if (status >= 500) console.error('[server]', e);
      if (!res.headersSent) json(res, status, { error: e?.message || 'внутренняя ошибка', ...(e?.needDownload ? { needDownload: e.needDownload } : {}), ...(e?.needKey ? { needKey: true } : {}) });
      else res.destroy();
    }
  });
  server.requestTimeout = 0;

  if (dev) {
    const { createServer } = await import('vite');
    vite = await createServer({
      root: APP_ROOT,
      appType: 'spa',
      server: { middlewareMode: true, hmr: { server } },
    });
  }
  const distDir = path.join(APP_ROOT, 'dist');

  async function handle(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const p = url.pathname;
    const seg = p.split('/').filter(Boolean).map(decodeURIComponent);

    // MCP: сюда ходят Claude Code и Codex, не браузер
    if (seg[0] === 'mcp') {
      if (!hosts.has(req.headers.host) || req.headers.origin || seg[1] !== ai.MCP_SECRET) return json(res, 403, { error: 'forbidden' });
      const body = req.method === 'POST' ? await readBody(req) : undefined;
      return ai.handleMcp(req, res, body);
    }

    if (seg[0] === 'api' || seg[0] === 'media' || seg[0] === 'exports' || seg[0] === 'cache') {
      if (!trusted(req)) return json(res, 403, { error: 'forbidden' });
    }

    if (seg[0] === 'cache' && seg.length === 3 && (req.method === 'GET' || req.method === 'HEAD')) {
      const name = path.basename(seg[2]);
      if (!/^exp_[\w.-]+\.mp4$/.test(name)) return json(res, 404, { error: 'not found' });
      return media.serveFile(req, res, path.join(projectDir(seg[1]), 'cache', name), { type: 'video/mp4' });
    }

    if (seg[0] === 'media' && seg.length >= 3 && (req.method === 'GET' || req.method === 'HEAD')) {
      return media.serveMedia(req, res, seg[1], seg[2], seg[3]);
    }
    if (seg[0] === 'exports' && seg.length === 3 && req.method === 'GET') {
      const file = path.join(projectDir(seg[1]), 'exports', path.basename(seg[2]));
      res.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`);
      return media.serveFile(req, res, file, { type: 'video/mp4' });
    }

    if (seg[0] === 'api') {
      const m = req.method;
      const route = seg.slice(1).join('/');

      if (route === 'boot' && m === 'GET') {
        return json(res, 200, { projects: storage.listProjects(), settings: publicSettings(), library: storage.listLibrary(), dataDir: DATA_DIR });
      }
      if (route === 'settings' && m === 'GET') return json(res, 200, publicSettings());
      if (route === 'settings' && m === 'POST') {
        const body = await readBody(req);
        const allowed = {};
        for (const k of ['lastProjectId', 'provider', 'model', 'webAccess', 'autoCapture', 'ttsVoice', 'sttLanguage', 'sttQuality', 'freeImages', 'lang']) if (body[k] !== undefined) allowed[k] = body[k];
        // ключи облачной озвучки: пустая строка стирает ключ
        for (const k of ['openaiApiKey', 'elevenlabsApiKey', 'pexelsApiKey', 'pixabayApiKey']) if (typeof body[k] === 'string') allowed[k] = body[k].trim() || undefined;
        patchSettings(allowed);
        return json(res, 200, publicSettings());
      }

      // ---- проекты
      if (route === 'projects' && m === 'GET') return json(res, 200, storage.listProjects());
      if (seg[1] === 'projects' && seg[2]) {
        const pid = safeId(seg[2]);
        if (seg.length === 3) {
          if (m === 'GET') return json(res, 200, storage.loadProject(pid));
          if (m === 'PUT') {
            storage.saveProject(pid, await readBody(req));
            return json(res, 200, { ok: true });
          }
          if (m === 'DELETE') {
            storage.deleteProject(pid);
            return json(res, 200, { ok: true });
          }
        }
        if (seg[3] === 'media' && seg.length === 4 && m === 'POST') {
          const asset = await media.importUpload(pid, req, url.searchParams.get('name') || 'file', url.searchParams.get('source') || undefined);
          return json(res, 200, asset);
        }
        if (seg[3] === 'media' && seg[4] === 'link' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, await media.importLinked(pid, body.path));
        }
        if (seg[3] === 'media' && seg[4] === 'url' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, await media.importUrl(pid, String(body.url || ''), body.name));
        }
        if (seg[3] === 'transcribe' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, await stt.transcribe(pid, body.assetId, body));
        }
        if (seg[3] === 'beats' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, await audio.detectBeats(pid, body.assetId));
        }
        if (seg[3] === 'loudness' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, await audio.measureLoudness(pid, body.assetId, body));
        }
        if (seg[3] === 'cover' && m === 'POST') {
          // сохранить кадр как картинку-обложку в папку экспорта проекта
          const clean = String(url.searchParams.get('name') || 'cover').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80) || 'cover';
          const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
          const dir = path.join(projectDir(pid), 'exports');
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, `${clean}_${stamp}.png`);
          const chunks = [];
          let size = 0;
          for await (const c of req) {
            size += c.length;
            if (size > 64 * 1024 * 1024) return json(res, 413, { error: 'слишком большая картинка' });
            chunks.push(c);
          }
          const buf = Buffer.concat(chunks);
          if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return json(res, 400, { error: 'ожидалась картинка PNG' });
          fs.writeFileSync(file, buf);
          return json(res, 200, { file, name: path.basename(file) });
        }
        if (seg[3] === 'tts' && m === 'POST') {
          return json(res, 200, await tts.speak(pid, await readBody(req)));
        }
        if (seg[3] === 'sfx' && m === 'POST') return json(res, 200, await sfx.makeSfx(pid, String((await readBody(req)).kind || '')));
        if (seg[3] === 'scenes' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, { times: await sfx.detectScenes(pid, body.assetId, body) });
        }
        if (seg[3] === 'frame' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, await sfx.grabFrame(pid, body.assetId, body.time));
        }
        if (seg[3] === 'clean' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, await audio.cleanVoice(pid, body.assetId, body));
        }
        if (seg[3] === 'track' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, await vision.trackSubject(pid, body.assetId));
        }
        if (seg[3] === 'image' && m === 'POST') {
          return json(res, 200, await image.generateImage(pid, await readBody(req)));
        }
        if (seg[3] === 'derive' && m === 'POST') {
          // новый проект из куска этого: медиафайлы подключаются под теми же id
          const next = await readBody(req);
          const nid = safeId(next?.id);
          if (nid === pid || fs.existsSync(path.join(projectDir(nid), 'project.json'))) return json(res, 400, { error: 'проект с таким id уже есть' });
          media.cloneAssets(pid, nid, (next.assets ?? []).map((a) => a.id));
          const swap = (v) => (typeof v === 'string' && v.startsWith(`/media/${pid}/`) ? `/media/${nid}/${v.slice(pid.length + 8)}` : v);
          for (const a of next.assets ?? []) {
            a.url = swap(a.url);
            a.thumb = swap(a.thumb);
            a.peaks = swap(a.peaks);
            if (a.strip) a.strip.url = swap(a.strip.url);
          }
          storage.saveProject(nid, next);
          return json(res, 200, { ok: true, id: nid });
        }
        if (seg[3] === 'silence' && m === 'POST') {
          const body = await readBody(req);
          return json(res, 200, { ranges: await media.detectSilence(pid, body.assetId, body) });
        }
      }

      if (route === 'style' && m === 'GET') return json(res, 200, { notes: readStyle() });
      if (route === 'style' && m === 'POST') return json(res, 200, { notes: writeStyle((await readBody(req)).notes) });
      if (route === 'image/status' && m === 'GET') return json(res, 200, await image.imageStatus());
      if (route === 'tts/voices' && m === 'GET') return json(res, 200, await tts.listVoices());
      if (route === 'stt/info' && m === 'GET') return json(res, 200, { ...stt.sttInfo(), language: readSettings().sttLanguage || 'russian', quality: readSettings().sttQuality || 'fast' });
      if (route === 'stock/status' && m === 'GET') return json(res, 200, stock.stockStatus());
      if (route === 'stock/search' && m === 'GET') {
        const q = url.searchParams;
        return json(res, 200, { items: await stock.searchStock({ q: q.get('q'), kind: q.get('kind') || 'video', orientation: q.get('orientation') || '', count: q.get('count') || 12 }) });
      }

      // ---- библиотека
      if (route === 'library' && m === 'GET') return json(res, 200, storage.listLibrary());
      if (route === 'library' && m === 'POST') return json(res, 200, storage.saveLibraryItem(await readBody(req)));
      if (seg[1] === 'library' && seg[2] && seg[3] === 'use' && m === 'POST') {
        storage.touchLibraryItem(seg[2]);
        return json(res, 200, { ok: true });
      }
      if (seg[1] === 'library' && seg[2] && m === 'DELETE') {
        storage.deleteLibraryItem(seg[2]);
        return json(res, 200, { ok: true });
      }

      // ---- экспорт
      if (route === 'export/start' && m === 'POST') {
        const body = await readBody(req);
        safeId(body.pid);
        return json(res, 200, await exporter.startExport(body));
      }
      if (route === 'export/frame' && m === 'POST') {
        await exporter.writeFrame(String(url.searchParams.get('id')), req);
        return json(res, 200, { ok: true });
      }
      if (route === 'export/chunk' && m === 'POST') {
        const q = url.searchParams;
        const color = q.get('matrix') ? { matrix: q.get('matrix'), primaries: q.get('primaries'), transfer: q.get('transfer'), fullRange: q.get('fullRange') } : null;
        await exporter.writeChunk(String(q.get('id')), req, q.get('frames'), color);
        return json(res, 200, { ok: true });
      }
      if (route === 'export/finish' && m === 'POST') return json(res, 200, await exporter.finishExport(String(url.searchParams.get('id'))));
      if (route === 'export/cancel' && m === 'POST') {
        exporter.cancelExport(String(url.searchParams.get('id')));
        return json(res, 200, { ok: true });
      }
      if (route === 'export/encoder' && m === 'GET') return json(res, 200, { encoder: await exporter.pickEncoder() });
      if (route === 'export/prepare' && m === 'POST') {
        const body = await readBody(req);
        return json(res, 200, { items: await exporter.prepareExport(safeId(body.pid), body.items) });
      }
      if (route === 'reveal' && m === 'POST') {
        const body = await readBody(req);
        // «Справка → Папка с данными»: открыть саму папку программы
        if (body.dir === 'data') {
          if (process.platform === 'win32') spawn('explorer.exe', [DATA_DIR], { detached: true, stdio: 'ignore' }).unref();
          return json(res, 200, { ok: true, dir: DATA_DIR });
        }
        const file = path.resolve(String(body.file || ''));
        if (!file.startsWith(DATA_DIR + path.sep) || !fs.existsSync(file)) return json(res, 400, { error: 'файл не найден' });
        if (process.platform === 'win32') spawn('explorer.exe', [`/select,${file}`], { detached: true, stdio: 'ignore' }).unref();
        return json(res, 200, { ok: true });
      }

      // ---- ИИ
      if (route === 'ai/providers' && m === 'GET') return json(res, 200, await ai.providers());
      if (route === 'ai/login' && m === 'POST') {
        const body = await readBody(req);
        await ai.login(body.provider, body);
        return json(res, 200, { ok: true });
      }
      if (route === 'ai/chat' && m === 'POST') {
        const body = await readBody(req);
        ai.chat({ ...body, port });
        return json(res, 202, { ok: true });
      }
      if (route === 'ai/stop' && m === 'POST') {
        ai.stop();
        return json(res, 200, { ok: true });
      }
      if (route === 'ai/reset' && m === 'POST') {
        ai.reset();
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'нет такого адреса' });
    }

    // ---- интерфейс
    if (vite) return vite.middlewares(req, res, () => json(res, 404, { error: 'not found' }));
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
    let file = path.join(distDir, path.normalize(p).replace(/^([/\\])+/, ''));
    if (!file.startsWith(distDir)) return json(res, 403, { error: 'forbidden' });
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(distDir, 'index.html');
    if (!fs.existsSync(file)) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Интерфейс не собран. Выполните: npm run build');
    }
    return media.serveFile(req, res, file, { maxAge: file.endsWith('index.html') ? 0 : 86400 });
  }

  function publicSettings() {
    // ключи наружу не отдаём — только признак, что они заданы
    const { anthropicApiKey, openaiApiKey, elevenlabsApiKey, pexelsApiKey, pixabayApiKey, openrouterApiKey, agentrouterApiKey, ...rest } = readSettings();
    return {
      ...rest,
      hasOpenaiKey: Boolean(openaiApiKey), hasElevenlabsKey: Boolean(elevenlabsApiKey), hasAnthropicKey: Boolean(anthropicApiKey),
      hasPexelsKey: Boolean(pexelsApiKey), hasPixabayKey: Boolean(pixabayApiKey),
    };
  }

  // ---- сокеты: редактор и поток кадров экспорта
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname !== '/ws') return; // остальное (HMR) обрабатывает Vite
    if (!hosts.has(req.headers.host) || !origins.has(req.headers.origin)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      ai.setEditor(ws);
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        try {
          ai.onEditorMessage(JSON.parse(data.toString()));
        } catch {
          /* мусор игнорируем */
        }
      });
      ws.on('close', () => {
        sockets.delete(ws);
        ai.clearEditor(ws);
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = `http://127.0.0.1:${port}`;
  console.log(`RikiddoFrame запущен: ${address}${dev ? ' (режим разработки)' : ''}`);
  return {
    address,
    port,
    close: async () => {
      await vite?.close();
      server.close();
    },
  };
}

// запуск напрямую: node server/index.mjs [--dev] [--port N]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const portArg = args.indexOf('--port');
  const port = portArg >= 0 ? Number(args[portArg + 1]) : Number(process.env.PORT) || 5177;
  startServer({ port, dev: args.includes('--dev') }).catch((e) => {
    console.error(e.code === 'EADDRINUSE' ? `Порт ${port} занят — RikiddoFrame уже запущен?` : e);
    process.exit(1);
  });
}
