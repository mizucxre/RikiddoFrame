// Экспорт: звук сводится ffmpeg'ом из исходников, кадры приходят из редактора по сокету
// сырыми RGBA и кодируются в H.264 (на видеокарте, если она умеет).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { FFMPEG, readIndex, run } from './media.mjs';
import { ensureProjectDirs, uid } from './paths.mjs';

const sessions = new Map();
let gpuEncoder; // undefined — ещё не проверяли, null — нет

export async function pickEncoder() {
  if (gpuEncoder !== undefined) return gpuEncoder ?? 'libx264';
  for (const enc of ['h264_nvenc', 'h264_qsv', 'h264_amf']) {
    try {
      await run(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=320x240:r=30:d=0.2', '-c:v', enc, '-f', 'null', '-']);
      gpuEncoder = enc;
      return enc;
    } catch {
      /* этот кодировщик на машине не работает */
    }
  }
  gpuEncoder = null;
  return 'libx264';
}

function encoderArgs(enc, quality) {
  const q = quality === 'high' ? 0 : quality === 'draft' ? 2 : 1;
  switch (enc) {
    case 'h264_nvenc':
      return { pix: 'yuv420p', args: ['-c:v', 'h264_nvenc', '-preset', ['p6', 'p5', 'p2'][q], '-rc', 'vbr', '-cq', ['17', '21', '27'][q], '-b:v', '0'] };
    case 'h264_qsv':
      return { pix: 'nv12', args: ['-c:v', 'h264_qsv', '-global_quality', ['18', '22', '28'][q]] };
    case 'h264_amf':
      return { pix: 'nv12', args: ['-c:v', 'h264_amf', '-quality', ['quality', 'balanced', 'speed'][q], '-rc', 'cqp', '-qp_i', ['17', '21', '27'][q], '-qp_p', ['19', '23', '29'][q]] };
    default:
      return { pix: 'yuv420p', args: ['-c:v', 'libx264', '-preset', ['medium', 'veryfast', 'ultrafast'][q], '-crf', ['17', '20', '26'][q]] };
  }
}

function intermediateArgs(enc) {
  // частые ключевые кадры: браузеру не приходится декодировать длинную цепочку на каждый кадр экспорта
  switch (enc) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p1', '-rc', 'constqp', '-qp', '17', '-g', '4', '-bf', '0'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '17', '-g', '4', '-bf', '0'];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '17', '-qp_p', '17', '-g', '4', '-bf', '0'];
    default: return ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '15', '-g', '4', '-bf', '0'];
  }
}

/**
 * Подготовить куски исходников к покадровому рендеру.
 * items: [{assetId, from, to, limit}] — секунды исходника и нужный размер по длинной стороне.
 */
export async function prepareExport(pid, items) {
  const index = readIndex(pid);
  const dir = ensureProjectDirs(pid);
  const cache = path.join(dir, 'cache');
  // старые промежуточные файлы больше не нужны
  for (const f of fs.readdirSync(cache)) {
    if (!f.startsWith('exp_') || !f.endsWith('.mp4')) continue;
    const full = path.join(cache, f);
    if (Date.now() - fs.statSync(full).mtimeMs > 24 * 3600 * 1000) fs.rmSync(full, { force: true });
  }
  const enc = await pickEncoder();
  const out = [];
  for (const it of items ?? []) {
    const entry = index[it.assetId];
    if (!entry) continue;
    const src = entry.playPath || entry.path;
    const from = Math.max(0, Number(it.from) || 0);
    const to = Math.max(from + 0.05, Number(it.to) || 0);
    const limit = Math.max(64, Math.round(Number(it.limit) || 0));
    const name = `exp_${it.assetId}_${Math.round(from * 1000)}_${Math.round(to * 1000)}_${limit}.mp4`;
    const file = path.join(cache, name);
    const fresh = fs.existsSync(file) && fs.statSync(file).size > 0 && fs.statSync(file).mtimeMs >= fs.statSync(src).mtimeMs;
    if (!fresh) {
      const k = `min(1,${limit}/max(iw,ih))`;
      const scale = `scale=w='trunc(iw*${k}/2)*2':h='trunc(ih*${k}/2)*2',format=yuv420p`;
      const base = ['-y', '-v', 'error', '-ss', from.toFixed(4), '-t', (to - from).toFixed(4), '-i', src, '-an', '-vf', scale];
      const tmp = `${file}.part.mp4`;
      try {
        await run(FFMPEG, [...base, ...intermediateArgs(enc), tmp], { collectStdout: false });
      } catch (e) {
        if (enc === 'libx264') throw e;
        await run(FFMPEG, [...base, ...intermediateArgs('libx264'), tmp], { collectStdout: false });
      }
      fs.renameSync(tmp, file);
    } else {
      const now = new Date();
      fs.utimesSync(file, now, fs.statSync(file).mtime);
    }
    out.push({ assetId: it.assetId, from, to, url: `/cache/${pid}/${name}` });
  }
  return out;
}

/** Громкость клипа: постоянная или кусочно-линейная кривая по ключам (время — от начала клипа) */
function volumeFilter(c) {
  const kfs = c.keyframes?.volume;
  if (!Array.isArray(kfs) || !kfs.length) return c.volume !== 1 ? [`volume=${c.volume.toFixed(3)}`] : [];
  // v0 + сумма «ступенек с наклоном»: каждая добавляет разницу между соседними ключами
  let expr = Math.max(0, kfs[0].v).toFixed(4);
  for (let i = 0; i < kfs.length - 1; i++) {
    const dv = Math.max(0, kfs[i + 1].v) - Math.max(0, kfs[i].v);
    if (Math.abs(dv) < 1e-5) continue;
    const dt = Math.max(0.001, kfs[i + 1].t - kfs[i].t);
    expr += `${dv >= 0 ? '+' : '-'}${Math.abs(dv).toFixed(4)}*clip((t-${kfs[i].t.toFixed(3)})/${dt.toFixed(3)},0,1)`;
  }
  return [`volume='${expr}':eval=frame`];
}

function atempoChain(speed) {
  const out = [];
  let s = speed;
  while (s > 2.0001) { out.push('atempo=2.0'); s /= 2; }
  while (s < 0.4999) { out.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-3) out.push(`atempo=${s.toFixed(5)}`);
  return out;
}

/** Свести звук проекта в один WAV. Возвращает путь или null, если звука нет. */
async function mixAudio(pid, project, total, tmp) {
  const index = readIndex(pid);
  const dir = ensureProjectDirs(pid);
  const muted = new Set(project.tracks.filter((t) => t.muted).map((t) => t.id));
  const clips = project.clips.filter((c) => {
    if (c.type !== 'video' && c.type !== 'audio') return false;
    if (c.muted || !(c.volume > 0) || muted.has(c.trackId) || c.start >= total) return false;
    const a = project.assets.find((x) => x.id === c.assetId);
    return Boolean(a?.hasAudio && index[a.id]);
  });
  if (!clips.length) return null;

  const rel = (file) => {
    const r = path.relative(dir, file);
    return r.startsWith('..') || path.isAbsolute(r) ? file : r;
  };
  const GROUP = 80;
  const groups = [];
  for (let g = 0; g * GROUP < clips.length; g++) {
    const part = clips.slice(g * GROUP, (g + 1) * GROUP);
    const args = ['-y', '-v', 'error'];
    const filters = [];
    part.forEach((c, i) => {
      const entry = index[c.assetId];
      args.push('-ss', c.in.toFixed(4), '-t', (c.duration * c.speed).toFixed(4), '-i', rel(entry.playPath || entry.path));
      const chain = ['aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo', ...atempoChain(c.speed)];
      chain.push(...volumeFilter(c));
      if (c.fadeIn > 0) chain.push(`afade=t=in:st=0:d=${Math.min(c.fadeIn, c.duration).toFixed(3)}`);
      if (c.fadeOut > 0) chain.push(`afade=t=out:st=${Math.max(0, c.duration - c.fadeOut).toFixed(3)}:d=${Math.min(c.fadeOut, c.duration).toFixed(3)}`);
      chain.push(`adelay=${Math.round(c.start * 1000)}:all=1`);
      filters.push(`[${i}:a:0]${chain.join(',')}[a${i}]`);
    });
    const labels = part.map((_, i) => `[a${i}]`).join('');
    filters.push(`${labels}amix=inputs=${part.length}:normalize=0:dropout_transition=0,apad[out]`);
    const script = path.join(tmp, `mix_${g}.txt`);
    fs.writeFileSync(script, filters.join(';\n'));
    const out = path.join(tmp, `mix_${g}.wav`);
    args.push('-filter_complex_script', script, '-map', '[out]', '-t', total.toFixed(4), '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', out);
    await run(FFMPEG, args, { collectStdout: false, cwd: dir });
    groups.push(out);
  }
  const final = path.join(tmp, 'audio.wav');
  const args = ['-y', '-v', 'error'];
  for (const g of groups) args.push('-i', g);
  const mix = groups.length > 1
    ? `${groups.map((_, i) => `[${i}:a]`).join('')}amix=inputs=${groups.length}:normalize=0:dropout_transition=0,alimiter=limit=0.96[out]`
    : '[0:a]alimiter=limit=0.96[out]';
  args.push('-filter_complex', mix, '-map', '[out]', '-c:a', 'pcm_s16le', final);
  await run(FFMPEG, args, { collectStdout: false });
  return final;
}


const PRIMARIES = { bt709: 1, bt470bg: 5, smpte170m: 6 };
const TRANSFER = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 };
const MATRIX = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 };

/**
 * Начать экспорт. mode "h264" — кадры уже сжаты в редакторе (аппаратно), ffmpeg только собирает файл;
 * mode "raw" — приходят сырые RGBA-кадры, кодирует ffmpeg.
 */
export async function startExport({ pid, project, width, height, fps, totalFrames, quality = 'normal', gpu = true, fileName, mode = 'raw' }) {
  width = Math.round(width / 2) * 2;
  height = Math.round(height / 2) * 2;
  if (!(width >= 16 && height >= 16 && width <= 7680 && height <= 7680)) throw Object.assign(new Error('недопустимый размер кадра'), { status: 400 });
  if (!(totalFrames >= 1)) throw Object.assign(new Error('проект пустой — нечего экспортировать'), { status: 400 });
  const id = uid('x');
  const dir = ensureProjectDirs(pid);
  const tmp = path.join(dir, 'cache', `export_${id}`);
  fs.mkdirSync(tmp, { recursive: true });
  const total = totalFrames / fps;

  let audio = null;
  try {
    audio = await mixAudio(pid, project, total, tmp);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw new Error(`не удалось свести звук: ${e.message}`);
  }

  const enc = mode === 'h264' ? 'webcodecs' : gpu ? await pickEncoder() : 'libx264';
  const clean = String(fileName || project.name || 'video').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80) || 'video';
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const out = path.join(dir, 'exports', `${clean}_${stamp}.mp4`);

  const session = {
    id, pid, child: null, out, tmp, width, height, fps, total, audio, quality, mode, frames: 0, stderr: '', finished: false, cancelled: false,
    encoder: enc, name: path.basename(out), exitCode: null, lastTouch: Date.now(), closed: null,
  };
  // если редактор закрыли посреди экспорта — не оставляем ffmpeg висеть
  session.watchdog = setInterval(() => {
    if (!session.finished && Date.now() - session.lastTouch > 120_000) cancelExport(id);
  }, 15_000);
  sessions.set(id, session);
  if (mode !== 'h264') spawnEncoder(session, null);
  return { id, encoder: enc, hasAudio: Boolean(audio) };
}

function spawnEncoder(s, color) {
  const args = ['-y', '-v', 'error'];
  if (s.mode === 'h264') {
    args.push('-f', 'h264', '-framerate', String(s.fps), '-i', 'pipe:0');
  } else {
    args.push('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${s.width}x${s.height}`, '-r', String(s.fps), '-i', 'pipe:0');
  }
  if (s.audio) args.push('-i', s.audio);
  args.push('-map', '0:v:0');
  if (s.audio) args.push('-map', '1:a:0');
  if (s.mode === 'h264') {
    args.push('-c:v', 'copy');
    // передаточную характеристику помечаем как bt709: так её ждут плееры и видеохостинги
    const tags = ['transfer_characteristics=1'];
    if (color) {
      if (PRIMARIES[color.primaries] !== undefined) tags.push(`colour_primaries=${PRIMARIES[color.primaries]}`);
      if (MATRIX[color.matrix] !== undefined) tags.push(`matrix_coefficients=${MATRIX[color.matrix]}`);
      if (color.fullRange === 'true' || color.fullRange === 'false') tags.push(`video_full_range_flag=${color.fullRange === 'true' ? 1 : 0}`);
    }
    // метки времени ставим сами, ровно по кадрам: в потоке от браузера частота указана неточно
    args.push('-bsf:v', `h264_metadata=${tags.join(':')},setts=ts=N/(${s.fps}*TB):duration=1/(${s.fps}*TB)`, '-video_track_timescale', '90000');
  } else {
    const { pix, args: encArgs } = encoderArgs(s.encoder, s.quality);
    args.push(
      '-vf', `scale=out_color_matrix=bt709:out_range=tv,format=${pix}`,
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      ...encArgs,
    );
  }
  if (s.audio) args.push('-c:a', 'aac', '-b:a', '192k');
  args.push('-t', s.total.toFixed(4), '-movflags', '+faststart', s.out);

  const child = spawn(FFMPEG, args, { windowsHide: true });
  s.child = child;
  child.stderr.on('data', (d) => {
    if (s.stderr.length < 20000) s.stderr += d.toString();
  });
  child.stdin.on('error', () => {});
  s.closed = new Promise((resolve) => {
    child.on('close', (code) => {
      s.finished = true;
      s.exitCode = code;
      resolve(code);
      cleanupSession(s);
    });
  });
}

function cleanupSession(s) {
  clearInterval(s.watchdog);
  if (s.exitCode !== 0 || s.cancelled) fs.rm(s.out, { force: true }, () => {});
  fs.rm(s.tmp, { recursive: true, force: true }, () => {});
  // запись о сессии живёт ещё немного, чтобы редактор успел забрать результат
  setTimeout(() => sessions.delete(s.id), 60_000);
}

function getSession(id) {
  const s = sessions.get(id);
  if (!s) throw Object.assign(new Error('сессия экспорта не найдена'), { status: 404 });
  return s;
}

const ffmpegError = (s) => `ffmpeg: ${s.stderr.split('\n').filter(Boolean).slice(-3).join(' | ') || `код ${s.exitCode}`}`;
const dead = (s) => Object.assign(new Error(s.cancelled ? 'экспорт отменён' : ffmpegError(s)), { status: 409 });

/** Писать тело запроса в ffmpeg по мере поступления, не накапливая его в памяти */
async function pump(s, req, limit) {
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) break;
    if (!s.child.stdin.write(chunk)) {
      await Promise.race([new Promise((r) => s.child.stdin.once('drain', r)), s.closed]);
      if (s.finished) throw dead(s);
    }
  }
  return size;
}

/** Принять один сырой кадр RGBA */
export async function writeFrame(id, req) {
  const s = getSession(id);
  if (s.finished || s.mode === 'h264') throw dead(s);
  s.lastTouch = Date.now();
  const expected = s.width * s.height * 4;
  const size = await pump(s, req, expected);
  if (size !== expected) {
    cancelExport(id);
    throw Object.assign(new Error(`кадр неверного размера: ${size} вместо ${expected}`), { status: 400 });
  }
  s.frames++;
  s.lastTouch = Date.now();
}

/** Принять порцию готового H.264 (Annex B). color — как редактор закодировал цвет. */
export async function writeChunk(id, req, frames, color) {
  const s = getSession(id);
  if (s.finished || s.mode !== 'h264') throw dead(s);
  s.lastTouch = Date.now();
  if (!s.child) spawnEncoder(s, color);
  await pump(s, req, 512 * 1024 * 1024);
  s.frames += Math.max(0, Number(frames) || 0);
  s.lastTouch = Date.now();
}

export async function finishExport(id) {
  const s = getSession(id);
  s.lastTouch = Date.now();
  if (!s.child) {
    cancelExport(id);
    throw new Error('не получено ни одного кадра');
  }
  if (!s.finished) s.child.stdin.end();
  await s.closed;
  if (s.cancelled) throw Object.assign(new Error('экспорт отменён'), { status: 409 });
  if (s.exitCode !== 0) throw new Error(ffmpegError(s));
  return { done: true, file: s.out, name: s.name, url: `/exports/${s.pid}/${encodeURIComponent(s.name)}`, frames: s.frames, encoder: s.encoder };
}

export function cancelExport(id) {
  const s = sessions.get(id);
  if (!s || s.finished) return;
  s.cancelled = true;
  if (s.child) s.child.kill();
  else {
    s.finished = true;
    s.exitCode = -1;
    cleanupSession(s);
  }
}
