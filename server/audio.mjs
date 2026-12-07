// Анализ и обработка звука: поиск ритма (долей), измерение громкости, очистка голоса от шума.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { FFMPEG, assetPaths, importFile, run } from './media.mjs';
import { ensureProjectDirs, uid } from './paths.mjs';

function decodeMono(file, sampleRate, maxSeconds = 1800) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ['-v', 'error', '-t', String(maxSeconds), '-i', file, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', '-'], { windowsHide: true });
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', reject);
    child.on('close', () => {
      const buf = Buffer.concat(chunks);
      const out = new Float32Array(Math.floor(buf.length / 4));
      new Uint8Array(out.buffer).set(buf.subarray(0, out.length * 4));
      resolve(out);
    });
  });
}

/**
 * Найти темп и доли. Возвращает время долей в секундах исходника.
 * Метод: огибающая «атак» (рост энергии, с упором на низкие частоты) → автокорреляция для темпа →
 * подбор фазы сетки → подтягивание каждой доли к ближайшей атаке.
 */
export async function detectBeats(pid, assetId) {
  const entry = assetPaths(pid, assetId);
  const sr = 11025;
  const x = await decodeMono(entry.playPath || entry.path, sr);
  if (x.length < sr * 2) throw Object.assign(new Error('слишком короткий звук, чтобы найти ритм'), { status: 400 });
  const hop = 110, win = 441;
  const fps = sr / hop;
  const frames = Math.floor((x.length - win) / hop);
  const a = 1 - Math.exp((-2 * Math.PI * 150) / sr);
  // энергия по кадрам: низкие частоты и весь спектр
  const low = new Float32Array(frames), full = new Float32Array(frames);
  // накопленные суммы квадратов: энергия любого окна — разность двух значений
  const sumL = new Float64Array(x.length + 1), sumF = new Float64Array(x.length + 1);
  let lp = 0;
  for (let n = 0; n < x.length; n++) {
    lp += a * (x[n] - lp);
    sumL[n + 1] = sumL[n] + lp * lp;
    sumF[n + 1] = sumF[n] + x[n] * x[n];
  }
  for (let i = 0; i < frames; i++) {
    const s = i * hop, e = s + win;
    low[i] = Math.log1p((sumL[e] - sumL[s]) * 400);
    full[i] = Math.log1p((sumF[e] - sumF[s]) * 100);
  }
  const env = new Float32Array(frames);
  for (let i = 1; i < frames; i++) env[i] = Math.max(0, low[i] - low[i - 1]) + 0.5 * Math.max(0, full[i] - full[i - 1]);
  // убираем медленный фон
  const half = Math.round(fps * 0.25);
  let sum = 0;
  const mean = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    sum += env[i];
    if (i >= half * 2) sum -= env[i - half * 2];
    mean[Math.max(0, i - half)] = sum / Math.min(i + 1, half * 2);
  }
  for (let i = 0; i < frames; i++) env[i] = Math.max(0, env[i] - mean[i]);

  // темп: автокорреляция в диапазоне 60–200 ударов в минуту, с мягким предпочтением около 120
  const minLag = Math.floor((fps * 60) / 200), maxLag = Math.ceil((fps * 60) / 60);
  let best = minLag, bestScore = -1, ac0 = 1e-9;
  for (let i = 0; i < frames; i++) ac0 += env[i] * env[i];
  const acAt = (lag) => {
    let s = 0;
    for (let i = 0; i + lag < frames; i++) s += env[i] * env[i + lag];
    return s;
  };
  const scores = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    scores[lag] = acAt(lag) * prior;
    if (scores[lag] > bestScore) {
      bestScore = scores[lag];
      best = lag;
    }
  }
  // уточняем период параболой по соседним значениям
  const y0 = scores[best - 1] || bestScore, y2 = scores[best + 1] || bestScore;
  const shift = y0 - 2 * bestScore + y2 !== 0 ? (0.5 * (y0 - y2)) / (y0 - 2 * bestScore + y2) : 0;
  const period = best + Math.max(-0.5, Math.min(0.5, shift));
  const bpm = (60 * fps) / period;

  // фаза: сдвиг сетки, при котором на доли приходится больше всего атак
  let bestOffset = 0, bestPhase = -1;
  for (let off = 0; off < Math.round(period); off++) {
    let s = 0;
    for (let k = 0; ; k++) {
      const i = Math.round(off + k * period);
      if (i >= frames) break;
      s += env[i];
    }
    if (s > bestPhase) {
      bestPhase = s;
      bestOffset = off;
    }
  }
  // идём по сетке и подтягиваем каждую долю к ближайшей атаке — так переживаем плавающий темп
  const beats = [];
  const reach = Math.max(1, Math.round(period * 0.12));
  let pos = bestOffset;
  while (pos < frames) {
    const c = Math.round(pos);
    let peak = c, peakV = -1;
    for (let i = Math.max(0, c - reach); i <= Math.min(frames - 1, c + reach); i++) {
      const v = env[i] * (1 - Math.abs(i - c) / (reach * 2.5));
      if (v > peakV) {
        peakV = v;
        peak = i;
      }
    }
    const used = peakV > 0.02 ? c + (peak - c) * 0.6 : c;
    beats.push(Math.round(((used * hop + win / 2) / sr) * 1000) / 1000);
    pos = used + period;
  }
  return { bpm: Math.round(bpm * 10) / 10, beats, confidence: Math.round(Math.min(1, acAt(best) / ac0) * 100) / 100 };
}

/** Интегральная громкость (LUFS) и пик участка звука */
export async function measureLoudness(pid, assetId, { from = 0, duration } = {}) {
  const entry = assetPaths(pid, assetId);
  const args = ['-hide_banner', '-nostats'];
  if (from > 0) args.push('-ss', Number(from).toFixed(3));
  if (duration > 0) args.push('-t', Number(duration).toFixed(3));
  args.push('-i', entry.playPath || entry.path, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-');
  const { stderr } = await run(FFMPEG, args, { collectStdout: false });
  const tail = stderr.slice(stderr.lastIndexOf('Summary:'));
  const lufs = Number((tail.match(/I:\s*(-?[\d.]+)\s*LUFS/) ?? [])[1]);
  const peak = Number((tail.match(/Peak:\s*(-?[\d.]+)\s*dBFS/) ?? [])[1]);
  if (!Number.isFinite(lufs)) throw new Error('не удалось измерить громкость — возможно, в этом участке тишина');
  return { lufs, peak: Number.isFinite(peak) ? peak : null };
}

// ---------- очистка голоса ----------

/**
 * Уровень шума записи: громкость самого тихого участка длиной 0.4 с (обычно это пауза между фразами).
 * Возвращает дБ или null, если тихих мест с шумом нет (в паузах цифровая тишина).
 */
function noiseFloor(file) {
  return new Promise((resolve, reject) => {
    const sr = 44100, win = sr / 20, span = 8;
    const child = spawn(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(sr), '-f', 'f32le', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const energy = [];
    let acc = 0, count = 0, carry = null;
    child.stdout.on('data', (chunk) => {
      if (carry) {
        chunk = Buffer.concat([carry, chunk]);
        carry = null;
      }
      const whole = chunk.length - (chunk.length % 4);
      for (let i = 0; i < whole; i += 4) {
        const v = chunk.readFloatLE(i);
        acc += v * v;
        if (++count >= win) {
          energy.push(acc / win);
          acc = 0;
          count = 0;
        }
      }
      if (whole < chunk.length) carry = chunk.subarray(whole);
    });
    child.on('error', reject);
    child.on('close', () => {
      let best = Infinity, sum = 0;
      for (let i = 0; i < energy.length; i++) {
        sum += energy[i];
        if (i >= span) sum -= energy[i - span];
        // участки с полной цифровой тишиной не считаются: там шума нет вовсе
        if (i >= span - 1 && sum / span > 1e-10 && sum / span < best) best = sum / span;
      }
      resolve(Number.isFinite(best) ? 10 * Math.log10(best) : null);
    });
  });
}

/** Насколько сильно давить шум (дБ) и насколько выше измеренного уровня считать шумом */
const CLEAN_LEVELS = {
  light: { nr: 10, over: 0, highpass: 70 },
  medium: { nr: 18, over: 3, highpass: 80 },
  strong: { nr: 28, over: 5, highpass: 90 },
};

/**
 * Сделать копию медиафайла с очищенным звуком (шум, гул). Шум измеряется в самом тихом месте записи,
 * и подавляется именно он. Видеодорожка копируется без пережатия, длительность не меняется —
 * клипы можно просто переключить на новый файл.
 * @returns asset, у которого в noise записан измеренный уровень шума (дБ)
 */
export async function cleanVoice(pid, assetId, { strength = 'medium' } = {}) {
  const entry = assetPaths(pid, assetId);
  if (entry.kind === 'image') throw Object.assign(new Error('в картинке нет звука'), { status: 400 });
  const level = CLEAN_LEVELS[strength] ?? CLEAN_LEVELS.medium;
  const src = entry.playPath || entry.path;
  const noise = await noiseFloor(src);
  const filters = [`highpass=f=${level.highpass}`];
  if (noise !== null && noise > -75) {
    // порог шума для фильтра — в его допустимых границах; запись без пауз (шум «громче» −25 дБ) давим осторожно
    const nf = Math.round(Math.min(-25, Math.max(-80, noise + level.over)));
    filters.push(`afftdn=nr=${level.nr}:nf=${nf}`);
    if (strength === 'strong') filters.push(`agate=threshold=${Math.min(0.05, 10 ** ((noise + 6) / 20)).toFixed(5)}:ratio=2:attack=10:release=250`);
  }
  const chain = filters.join(',');
  const dir = ensureProjectDirs(pid);
  const stem = path.basename(entry.name || 'звук').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/ \(чистый звук\)$/, '');
  const video = entry.kind === 'video';
  const webm = video && path.extname(src).toLowerCase() === '.webm';
  const ext = video ? (webm ? '.webm' : '.mp4') : '.flac';
  const file = path.join(dir, 'media', `${uid('f')}_clean${ext}`);
  const args = ['-y', '-v', 'error', '-i', src];
  if (video) args.push('-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-af', chain, ...(webm ? ['-c:a', 'libopus', '-b:a', '160k'] : ['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart']));
  else args.push('-vn', '-af', chain, '-c:a', 'flac');
  args.push(file);
  try {
    await run(FFMPEG, args);
    const asset = await importFile(pid, file, { name: `${stem} (чистый звук)${ext}`, source: `clean:${assetId}` });
    return { ...asset, noise: noise === null ? null : Math.round(noise) };
  } catch (e) {
    fs.rm(file, { force: true }, () => {});
    throw e;
  }
}
