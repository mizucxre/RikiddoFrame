// Импорт и обслуживание медиафайлов: проверка через ffprobe, перекодирование в формат,
// который умеет браузер, превью, лента кадров, пики звука, загрузка по ссылке.
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { ensureProjectDirs, projectDir, readJson, writeJson, safeId, uid } from './paths.mjs';

export const FFMPEG = ffmpegPath;
export const FFPROBE = ffprobeStatic.path;

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.jfif', '.webp', '.bmp', '.avif']);
const MEDIA_EXT = new Set([
  ...IMAGE_EXT, '.gif', '.tif', '.tiff', '.heic',
  '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.wmv', '.flv', '.ts', '.mpg', '.mpeg', '.3gp',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wma', '.aiff',
]);
const BROWSER_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const BROWSER_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_f32le', 'pcm_s24le']);
const MAX_DOWNLOAD = 2 * 1024 * 1024 * 1024;

export const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp', '.avif': 'image/avif', '.gif': 'image/gif',
  '.json': 'application/json', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

export function run(bin, args, { input, onStderr, signal, collectStdout = true, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true, signal, cwd });
    const out = [];
    let err = '';
    child.stdout.on('data', (d) => collectStdout && out.push(d));
    child.stderr.on('data', (d) => {
      const s = d.toString();
      if (err.length < 200_000) err += s;
      onStderr?.(s);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err });
      else reject(new Error(`${path.basename(bin)} завершился с кодом ${code}: ${err.split('\n').filter(Boolean).slice(-3).join(' | ')}`));
    });
    if (input) child.stdin.end(input);
  });
}

export async function probe(file) {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  return JSON.parse(stdout.toString('utf8'));
}

const fraction = (s) => {
  if (!s) return 0;
  const [a, b] = String(s).split('/').map(Number);
  return b ? a / b : a || 0;
};

// ---------- индекс файлов проекта ----------

const indexFile = (pid) => path.join(projectDir(pid), 'assets.json');
export const readIndex = (pid) => readJson(indexFile(pid), {});
function patchIndex(pid, assetId, entry) {
  const idx = readIndex(pid);
  idx[assetId] = { ...(idx[assetId] ?? {}), ...entry };
  writeJson(indexFile(pid), idx);
}
export function assetPaths(pid, assetId) {
  const e = readIndex(pid)[safeId(assetId)];
  if (!e) throw Object.assign(new Error('медиафайл не найден'), { status: 404 });
  return e;
}
const cacheFile = (pid, assetId, suffix) => path.join(projectDir(pid), 'cache', `${assetId}.${suffix}`);

/** Жёсткая ссылка вместо копии, где это возможно: мгновенно и не занимает места */
function linkOrCopy(from, to) {
  if (fs.existsSync(to)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.linkSync(from, to);
  } catch {
    fs.copyFileSync(from, to);
  }
}

/**
 * Подключить медиафайлы одного проекта к другому под теми же id (для проектов, собранных из куска другого).
 * Файлы, лежащие внутри исходного проекта, получают ссылку в новом — так новый проект переживёт удаление исходного.
 */
export function cloneAssets(srcPid, dstPid, assetIds) {
  const srcDir = projectDir(srcPid);
  const dstDir = ensureProjectDirs(dstPid);
  const src = readIndex(srcPid);
  const dst = readIndex(dstPid);
  const move = (file) => {
    if (!file || !path.resolve(file).startsWith(srcDir + path.sep)) return file;
    const to = path.join(dstDir, path.relative(srcDir, path.resolve(file)));
    linkOrCopy(file, to);
    return to;
  };
  const cached = fs.existsSync(path.join(srcDir, 'cache')) ? fs.readdirSync(path.join(srcDir, 'cache')) : [];
  for (const id of assetIds) {
    const e = src[safeId(id)];
    if (!e) continue;
    dst[id] = { ...e, path: move(e.path), playPath: move(e.playPath) };
    // превью, лента кадров, пики звука и готовые расшифровки — чтобы не считать заново
    for (const f of cached) if (f.startsWith(`${id}.`) && !f.includes('.play.')) linkOrCopy(path.join(srcDir, 'cache', f), path.join(dstDir, 'cache', f));
  }
  writeJson(indexFile(dstPid), dst);
}

// ---------- импорт ----------

const listeners = new Set();
export const onAssetUpdate = (fn) => listeners.add(fn);
const emit = (pid, asset) => listeners.forEach((fn) => fn(pid, asset));

/**
 * Зарегистрировать файл как медиа проекта.
 * @param {string} pid
 * @param {string} file абсолютный путь
 * @param {{name?: string, source?: string, forceTranscode?: boolean}} opts
 */
export async function importFile(pid, file, opts = {}) {
  ensureProjectDirs(pid);
  const ext = path.extname(file).toLowerCase();
  const info = await probe(file).catch(() => {
    throw Object.assign(new Error('файл не удалось прочитать как видео, звук или картинку'), { status: 400 });
  });
  const streams = info.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(info.format?.duration) || Number(v?.duration) || Number(a?.duration) || 0;

  let kind;
  if (IMAGE_EXT.has(ext) || ext === '.tif' || ext === '.tiff' || ext === '.heic') kind = 'image';
  else if (v && duration <= 0.05 && ext !== '.gif') kind = 'image';
  else if (v) kind = 'video';
  else if (a) kind = 'audio';
  else throw Object.assign(new Error('в файле нет ни видео, ни звука'), { status: 400 });

  const id = uid('a');
  const name = opts.name || path.basename(file);
  let playPath = file;
  let width = 0, height = 0, fps = 0;

  if (kind === 'image') {
    width = v?.width || 0;
    height = v?.height || 0;
    if (!IMAGE_EXT.has(ext)) {
      playPath = cacheFile(pid, id, 'play.png');
      await run(FFMPEG, ['-y', '-v', 'error', '-i', file, '-frames:v', '1', playPath]);
    }
  } else if (kind === 'video') {
    const rot = Math.abs(Number(v.tags?.rotate ?? v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? 0)) % 180;
    width = rot === 90 ? v.height : v.width;
    height = rot === 90 ? v.width : v.height;
    fps = fraction(v.avg_frame_rate) || fraction(v.r_frame_rate) || 30;
    if (fps > 240) fps = fraction(v.r_frame_rate) || 30;
    const pix = v.pix_fmt || '';
    const videoOk = BROWSER_VIDEO.has(v.codec_name) && !/10|12|422|444/.test(pix);
    const containerOk = ['.mp4', '.m4v', '.mov', '.webm'].includes(ext);
    const audioOk = !a || BROWSER_AUDIO.has(a.codec_name);
    if (opts.forceTranscode || !videoOk) {
      playPath = cacheFile(pid, id, 'play.mp4');
      await run(FFMPEG, [
        '-y', '-v', 'error', '-i', file,
        '-map', '0:v:0', ...(a ? ['-map', '0:a:0'] : []),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-vsync', 'cfr',
        ...(a ? ['-c:a', 'aac', '-b:a', '192k'] : []),
        '-movflags', '+faststart', playPath,
      ]);
      const again = await probe(playPath);
      const nv = again.streams.find((s) => s.codec_type === 'video');
      if (nv) {
        width = nv.width;
        height = nv.height;
        fps = fraction(nv.avg_frame_rate) || fps;
      }
    } else if (!containerOk || !audioOk) {
      playPath = cacheFile(pid, id, 'play.mp4');
      await run(FFMPEG, [
        '-y', '-v', 'error', '-i', file, '-map', '0:v:0', ...(a ? ['-map', '0:a:0'] : []),
        '-c:v', 'copy', ...(a ? ['-c:a', 'aac', '-b:a', '192k'] : []), '-movflags', '+faststart', playPath,
      ]);
    }
  } else if (!a || !BROWSER_AUDIO.has(a.codec_name) || !['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac'].includes(ext)) {
    playPath = cacheFile(pid, id, 'play.m4a');
    await run(FFMPEG, ['-y', '-v', 'error', '-i', file, '-vn', '-c:a', 'aac', '-b:a', '192k', playPath]);
  }

  let playDuration = duration;
  if (playPath !== file && kind !== 'image') {
    const again = await probe(playPath).catch(() => null);
    playDuration = Number(again?.format?.duration) || duration;
  }

  const base = `/media/${pid}/${id}`;
  const asset = {
    id, name, kind,
    url: base,
    duration: kind === 'image' ? 0 : playDuration,
    width, height,
    fps: kind === 'video' ? Math.round(fps * 1000) / 1000 : 0,
    hasAudio: kind === 'audio' || Boolean(a),
    source: opts.source,
    size: fs.statSync(file).size,
  };
  patchIndex(pid, id, { path: file, playPath, name, kind });

  if (kind !== 'audio') {
    try {
      const thumb = cacheFile(pid, id, 'thumb.jpg');
      const at = kind === 'video' ? Math.min(1, playDuration / 2) : 0;
      await run(FFMPEG, ['-y', '-v', 'error', ...(kind === 'video' ? ['-ss', at.toFixed(3)] : []), '-i', playPath, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', thumb]);
      asset.thumb = `${base}/thumb`;
    } catch {
      /* без превью тоже можно жить */
    }
  }

  // тяжёлые штуки — в фоне, интерфейс получит обновление по сокету
  queueMicrotask(async () => {
    try {
      if (kind === 'video') {
        const strip = await makeStrip(pid, id, playPath, playDuration, width, height);
        if (strip) emit(pid, { id, strip });
      }
      if (asset.hasAudio) {
        await makePeaks(pid, id, playPath);
        emit(pid, { id, peaks: `${base}/peaks` });
      }
    } catch (e) {
      console.warn('[media] фоновая обработка:', e.message);
    }
  });

  return asset;
}

async function makeStrip(pid, id, file, duration, width, height) {
  if (!duration || !width || !height) return null;
  const n = Math.max(1, Math.min(30, Math.ceil(duration / 2)));
  const h = 48;
  const w = Math.max(2, Math.round((h * width) / height / 2) * 2);
  const args = ['-y', '-v', 'error'];
  for (let i = 0; i < n; i++) args.push('-ss', (((i + 0.5) * duration) / n).toFixed(3), '-i', file);
  const scaled = Array.from({ length: n }, (_, i) => `[${i}:v]scale=${w}:${h},setsar=1[v${i}]`).join(';');
  const filter = n === 1 ? `[0:v]scale=${w}:${h},setsar=1[out]` : `${scaled};${Array.from({ length: n }, (_, i) => `[v${i}]`).join('')}hstack=inputs=${n}[out]`;
  args.push('-filter_complex', filter, '-map', '[out]', '-frames:v', '1', '-q:v', '6', cacheFile(pid, id, 'strip.jpg'));
  await run(FFMPEG, args);
  return { url: `/media/${pid}/${id}/strip`, count: n, w, h, interval: duration / n };
}

const PEAK_RATE = 40;
function makePeaks(pid, id, file) {
  return new Promise((resolve, reject) => {
    const sampleRate = 4000;
    const bucket = sampleRate / PEAK_RATE;
    const child = spawn(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', '-'], { windowsHide: true });
    const peaks = [];
    let max = 0, count = 0, carry = null;
    child.stdout.on('data', (chunk) => {
      if (carry) {
        chunk = Buffer.concat([carry, chunk]);
        carry = null;
      }
      const even = chunk.length - (chunk.length % 2);
      for (let i = 0; i < even; i += 2) {
        const v = Math.abs(chunk.readInt16LE(i));
        if (v > max) max = v;
        if (++count >= bucket) {
          peaks.push(Math.min(255, Math.round((max / 32768) * 255)));
          max = 0;
          count = 0;
        }
      }
      if (even < chunk.length) carry = chunk.subarray(even);
    });
    child.on('error', reject);
    child.on('close', () => {
      if (count > 0) peaks.push(Math.min(255, Math.round((max / 32768) * 255)));
      writeJson(cacheFile(pid, id, 'peaks.json'), { rate: PEAK_RATE, peaks });
      resolve();
    });
  });
}

/** Сохранить тело запроса как файл проекта и импортировать его */
export async function importUpload(pid, req, name, source) {
  const dir = ensureProjectDirs(pid);
  const clean = path.basename(name || 'file').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120) || 'file';
  const ext = path.extname(clean).toLowerCase();
  if (!MEDIA_EXT.has(ext)) throw Object.assign(new Error(`формат ${ext || '(без расширения)'} не поддерживается`), { status: 400 });
  const file = path.join(dir, 'media', `${uid('f')}_${clean}`);
  await pipeline(req, fs.createWriteStream(file));
  try {
    return await importFile(pid, file, { name: clean, source, forceTranscode: source === 'capture' && ext === '.webm' });
  } catch (e) {
    fs.rm(file, { force: true }, () => {});
    throw e;
  }
}

/** Подключить файл с диска без копирования (для настольной версии) */
export async function importLinked(pid, file) {
  const abs = path.resolve(String(file));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw Object.assign(new Error('файл не найден'), { status: 404 });
  if (!MEDIA_EXT.has(path.extname(abs).toLowerCase())) throw Object.assign(new Error('формат не поддерживается'), { status: 400 });
  return importFile(pid, abs, { name: path.basename(abs) });
}

// ---------- загрузка из интернета ----------

function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a >= 224;
  }
  const s = ip.toLowerCase();
  return s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80') || s.startsWith('::ffff:');
}

async function assertPublicUrl(urlStr) {
  let u;
  try {
    u = new URL(urlStr);
  } catch {
    throw Object.assign(new Error('это не ссылка'), { status: 400 });
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw Object.assign(new Error('поддерживаются только http(s)-ссылки'), { status: 400 });
  const addrs = await dns.lookup(u.hostname, { all: true }).catch(() => []);
  if (!addrs.length) throw Object.assign(new Error(`не удалось найти сервер ${u.hostname}`), { status: 400 });
  if (addrs.some((x) => isPrivateAddress(x.address))) throw Object.assign(new Error('ссылки на локальную сеть запрещены'), { status: 400 });
  return u;
}

const TYPE_EXT = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif', 'image/bmp': '.bmp',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv',
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/ogg': '.ogg', 'audio/flac': '.flac',
};

/** Скачать медиафайл по прямой ссылке в проект */
export async function importUrl(pid, urlStr, name) {
  const dir = ensureProjectDirs(pid);
  let current = urlStr;
  for (let hop = 0; hop < 6; hop++) {
    const u = await assertPublicUrl(current);
    const res = await fetch(u, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (compatible; media-fetch)', accept: '*/*' }, signal: AbortSignal.timeout(180_000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), u).href;
      continue;
    }
    if (!res.ok) throw Object.assign(new Error(`сервер ответил ${res.status} — файл по этой ссылке недоступен`), { status: 400 });
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const urlExt = path.extname(u.pathname).toLowerCase();
    const ext = TYPE_EXT[type] || (MEDIA_EXT.has(urlExt) ? urlExt : '');
    const isMedia = type.startsWith('image/') || type.startsWith('video/') || type.startsWith('audio/') || (type === 'application/octet-stream' && MEDIA_EXT.has(urlExt));
    if (!isMedia || !ext) {
      throw Object.assign(new Error(`по ссылке лежит не медиафайл (${type || 'неизвестный тип'}). Нужна прямая ссылка на картинку, видео или звук`), { status: 400 });
    }
    const length = Number(res.headers.get('content-length') || 0);
    if (length > MAX_DOWNLOAD) throw Object.assign(new Error('файл больше 2 ГБ'), { status: 400 });
    const baseName = (name || decodeURIComponent(path.basename(u.pathname)) || 'download').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100);
    const finalName = path.extname(baseName).toLowerCase() === ext ? baseName : `${baseName.replace(/\.[a-z0-9]{1,5}$/i, '')}${ext}`;
    const file = path.join(dir, 'media', `${uid('f')}_${finalName}`);
    let received = 0;
    const body = Readable.fromWeb(res.body);
    body.on('data', (chunk) => {
      received += chunk.length;
      if (received > MAX_DOWNLOAD) body.destroy(new Error('файл больше 2 ГБ'));
    });
    await pipeline(body, fs.createWriteStream(file));
    try {
      return await importFile(pid, file, { name: finalName, source: urlStr });
    } catch (e) {
      fs.rm(file, { force: true }, () => {});
      throw e;
    }
  }
  throw Object.assign(new Error('слишком много перенаправлений'), { status: 400 });
}

// ---------- анализ ----------

/** Найти тишину в звуке файла. Возвращает отрезки в секундах исходника. */
export async function detectSilence(pid, assetId, { noiseDb = -35, minDuration = 0.35 } = {}) {
  const { path: src } = assetPaths(pid, assetId);
  const n = Math.max(-80, Math.min(-10, Number(noiseDb) || -35));
  const d = Math.max(0.05, Math.min(10, Number(minDuration) || 0.35));
  const { stderr } = await run(FFMPEG, ['-hide_banner', '-nostats', '-i', src, '-vn', '-af', `silencedetect=noise=${n}dB:d=${d}`, '-f', 'null', '-'], { collectStdout: false });
  const ranges = [];
  let start = null;
  for (const line of stderr.split('\n')) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/);
    if (s) start = Math.max(0, Number(s[1]));
    const e = line.match(/silence_end:\s*([\d.]+)/);
    if (e && start !== null) {
      ranges.push([Math.round(start * 1000) / 1000, Math.round(Number(e[1]) * 1000) / 1000]);
      start = null;
    }
  }
  return ranges;
}

// ---------- раздача файлов ----------

export function serveFile(req, res, file, { type, maxAge = 0 } = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    res.writeHead(404).end('not found');
    return;
  }
  const headers = {
    'content-type': type || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': maxAge ? `private, max-age=${maxAge}` : 'no-cache',
    'x-content-type-options': 'nosniff',
  };
  const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  if (range) {
    let start = range[1] ? Number(range[1]) : 0;
    let end = range[2] ? Number(range[2]) : stat.size - 1;
    if (!range[1] && range[2]) {
      start = Math.max(0, stat.size - Number(range[2]));
      end = stat.size - 1;
    }
    end = Math.min(end, stat.size - 1);
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end();
      return;
    }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1 });
    if (req.method === 'HEAD') return void res.end();
    fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, 'content-length': stat.size });
  if (req.method === 'HEAD') return void res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

/** /media/<pid>/<assetId>[/thumb|strip|peaks] */
export function serveMedia(req, res, pid, assetId, variant) {
  safeId(pid);
  safeId(assetId);
  if (variant === 'thumb') return serveFile(req, res, cacheFile(pid, assetId, 'thumb.jpg'), { maxAge: 86400 });
  if (variant === 'strip') return serveFile(req, res, cacheFile(pid, assetId, 'strip.jpg'), { maxAge: 86400 });
  if (variant === 'peaks') return serveFile(req, res, cacheFile(pid, assetId, 'peaks.json'), { maxAge: 86400 });
  const entry = readIndex(pid)[assetId];
  if (!entry) return void res.writeHead(404).end('not found');
  const file = entry.playPath || entry.path;
  const ext = path.extname(file).toLowerCase();
  serveFile(req, res, file, { type: MIME[ext], maxAge: 3600 });
}
