// Поиск человека в кадре. По нему «автокадр» держит героя в центре, когда ролик
// переводят в другой формат (например, горизонтальное видео — в вертикальное).
// Модель небольшая, работает на процессоре и скачивается один раз в data/models.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, projectDir, readJson, safeId, writeJson } from './paths.mjs';
import { FFMPEG, assetPaths, probe } from './media.mjs';

const MODEL = 'Xenova/yolos-tiny';
const FRAME_H = 384;
const MAX_FRAMES = 480;

const listeners = new Set();
export const onVisionNote = (fn) => listeners.add(fn);
const note = (key, text) => listeners.forEach((fn) => fn(key, text));

let detector = null;
function loadDetector(key) {
  detector ??= (async () => {
    const { pipeline, env, RawImage } = await import('@huggingface/transformers');
    env.cacheDir = path.join(DATA_DIR, 'models');
    env.allowLocalModels = false;
    let shown = -1;
    const pipe = await pipeline('object-detection', MODEL, {
      dtype: 'q8',
      device: 'cpu',
      progress_callback: (p) => {
        if (p.status !== 'progress' || !String(p.file ?? '').endsWith('.onnx')) return;
        const pct = Math.floor(p.progress ?? 0);
        if (pct !== shown && pct % 10 === 0) {
          shown = pct;
          note(key, `скачиваю модель поиска людей: ${pct}%`);
        }
      },
    });
    return { pipe, RawImage };
  })().catch((e) => {
    detector = null;
    throw new Error(`не удалось загрузить модель поиска людей: ${e.message}`);
  });
  return detector;
}

/** Размер кадра с учётом поворота, записанного в файле */
async function frameSize(file) {
  const info = await probe(file);
  const v = (info.streams ?? []).find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!v) throw Object.assign(new Error('в файле нет видео'), { status: 400 });
  const rot = Math.abs(Number(v.tags?.rotate ?? v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? 0)) % 180;
  const duration = Number(info.format?.duration) || Number(v.duration) || 0;
  return rot === 90 ? { w: v.height, h: v.width, duration } : { w: v.width, h: v.height, duration };
}

let queue = Promise.resolve();

/**
 * Найти главного человека в кадре на протяжении всего файла.
 * Возвращает { rate, samples: [[t, cx, cy, w, h] | [t]] } — центр и размер рамки в долях кадра;
 * запись из одного времени значит «человека в этот момент не видно».
 */
export function trackSubject(pid, assetId) {
  safeId(pid);
  safeId(assetId);
  const cacheFile = path.join(projectDir(pid), 'cache', `${assetId}.track.json`);
  const cached = readJson(cacheFile, null);
  if (cached?.samples) return Promise.resolve(cached);
  const key = `track:${assetId}`;
  // по одному разбору за раз: модель занимает все ядра
  const job = queue.then(async () => {
    const entry = assetPaths(pid, assetId);
    const file = entry.playPath || entry.path;
    if (entry.kind === 'audio') throw Object.assign(new Error('это звук — искать в нём человека негде'), { status: 400 });
    const size = await frameSize(file);
    const still = entry.kind === 'image' || size.duration <= 0.05;
    const ow = Math.max(2, Math.round((FRAME_H * size.w) / size.h / 2) * 2);
    const rate = still ? 1 : Math.min(2, Math.max(0.2, MAX_FRAMES / size.duration));
    const total = still ? 1 : Math.max(1, Math.ceil(size.duration * rate));
    const { pipe, RawImage } = await loadDetector(key);
    note(key, 'ищу человека в кадре');

    const args = ['-v', 'error', '-i', file, '-an', '-vf', `${still ? '' : `fps=${rate.toFixed(4)},`}scale=${ow}:${FRAME_H}`, ...(still ? ['-frames:v', '1'] : []), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'];
    const child = spawn(FFMPEG, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const frameBytes = ow * FRAME_H * 3;
    const samples = [];
    let buf = Buffer.alloc(0);
    let prev = null;
    let shown = -1;
    const analyse = async (frame) => {
      const i = samples.length;
      const t = Math.round(((i + 0.5) / rate) * 1000) / 1000;
      const out = await pipe(new RawImage(new Uint8ClampedArray(frame), ow, FRAME_H, 3), { threshold: 0.45, percentage: true });
      let best = null, bestScore = 0;
      for (const d of out) {
        if (d.label !== 'person') continue;
        const w = d.box.xmax - d.box.xmin, h = d.box.ymax - d.box.ymin;
        const cx = (d.box.xmin + d.box.xmax) / 2, cy = (d.box.ymin + d.box.ymax) / 2;
        // главный — самый крупный, с поправкой на то, за кем следили в прошлом кадре
        const stick = prev ? 1 - Math.min(1, Math.hypot(cx - prev[0], cy - prev[1])) * 0.6 : 1;
        const score = w * h * d.score * stick;
        if (score > bestScore) {
          bestScore = score;
          best = [cx, cy, w, h];
        }
      }
      if (best) prev = best;
      samples.push(best ? [still ? 0 : t, ...best.map((v) => Math.round(v * 1000) / 1000)] : [still ? 0 : t]);
      const pct = Math.floor((samples.length / total) * 10) * 10;
      if (pct !== shown && total > 8) {
        shown = pct;
        note(key, `ищу человека в кадре: ${Math.min(100, pct)}%`);
      }
    };
    // читаем кадры по одному: поток сам притормаживает ffmpeg, пока идёт разбор
    for await (const chunk of child.stdout) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= frameBytes) {
        await analyse(buf.subarray(0, frameBytes));
        buf = buf.subarray(frameBytes);
      }
    }
    if (!samples.length) throw new Error('не удалось прочитать кадры видео');
    const result = { rate, found: samples.filter((s) => s.length > 1).length, samples };
    writeJson(cacheFile, result);
    return result;
  });
  queue = job.catch(() => {});
  return job;
}
