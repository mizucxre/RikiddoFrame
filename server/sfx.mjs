// Звуковые эффекты для монтажа: синтезируются на месте через ffmpeg — без скачивания и без чужих библиотек.
// Плюс два помощника по картинке: поиск смен сцен и стоп-кадр.
import fs from 'node:fs';
import path from 'node:path';
import { ensureProjectDirs, uid } from './paths.mjs';
import { FFMPEG, assetPaths, importFile, run } from './media.mjs';

/** Вид эффекта → [название, длительность, источники lavfi, фильтр сведения] */
const SFX = {
  whoosh: {
    title: 'Вжух', dur: 0.7,
    inputs: ['anoisesrc=d=0.7:c=pink:a=0.9:r=44100'],
    filter: '[0:a]highpass=f=300,lowpass=f=5000,afade=t=in:d=0.34:curve=qsin,afade=t=out:st=0.34:d=0.36:curve=qsin,volume=3[a]',
  },
  swish: {
    title: 'Свист', dur: 0.32,
    inputs: ['anoisesrc=d=0.32:c=white:a=0.6:r=44100'],
    filter: '[0:a]highpass=f=2200,lowpass=f=9000,afade=t=in:d=0.14:curve=qsin,afade=t=out:st=0.14:d=0.18:curve=qsin,volume=2.2[a]',
  },
  impact: {
    title: 'Удар', dur: 0.8,
    inputs: ["aevalsrc='0.95*sin(2*PI*(95*t-55*t*t))*exp(-5*t)':d=0.8:s=44100", 'anoisesrc=d=0.8:c=brown:a=0.9:r=44100'],
    filter: '[1:a]lowpass=f=900,afade=t=out:st=0.02:d=0.16[n];[0:a][n]amix=inputs=2:normalize=0,alimiter=limit=0.95[a]',
  },
  riser: {
    title: 'Нарастание', dur: 1.6,
    inputs: ["aevalsrc='0.35*sin(2*PI*(180*t+260*t*t))':d=1.6:s=44100", 'anoisesrc=d=1.6:c=pink:a=0.7:r=44100'],
    filter: '[1:a]highpass=f=1200[n];[0:a][n]amix=inputs=2:normalize=0,afade=t=in:d=1.5:curve=exp,afade=t=out:st=1.54:d=0.06,volume=1.6[a]',
  },
  pop: { title: 'Хлопок', dur: 0.14, inputs: ["aevalsrc='0.9*sin(2*PI*(620*t-1700*t*t))*exp(-24*t)':d=0.14:s=44100"], filter: '[0:a]anull[a]' },
  click: { title: 'Щелчок', dur: 0.05, inputs: ["aevalsrc='0.8*sin(2*PI*2100*t)*exp(-110*t)':d=0.05:s=44100"], filter: '[0:a]anull[a]' },
  ding: { title: 'Дзынь', dur: 1.0, inputs: ["aevalsrc='(0.55*sin(2*PI*1318.5*t)+0.35*sin(2*PI*1975.5*t))*exp(-4.2*t)':d=1:s=44100"], filter: '[0:a]afade=t=in:d=0.004[a]' },
  glitch: {
    title: 'Глитч', dur: 0.36,
    inputs: ['anoisesrc=d=0.36:c=white:a=0.6:r=44100'],
    filter: '[0:a]acrusher=bits=5:mix=1:mode=log:aa=1,tremolo=f=26:d=1,afade=t=out:st=0.3:d=0.06[a]',
  },
};

export const sfxList = () => Object.entries(SFX).map(([id, s]) => ({ id, title: s.title, duration: s.dur }));

/** Сделать звуковой эффект и добавить его в медиа проекта. @returns asset */
export async function makeSfx(pid, kind) {
  const s = SFX[kind];
  if (!s) throw Object.assign(new Error(`нет звука "${kind}". Доступные: ${Object.keys(SFX).join(', ')}`), { status: 400 });
  const dir = ensureProjectDirs(pid);
  const file = path.join(dir, 'media', `${uid('sfx')}_${kind}.wav`);
  const args = ['-y', '-v', 'error'];
  for (const input of s.inputs) args.push('-f', 'lavfi', '-i', input);
  args.push('-filter_complex', s.filter, '-map', '[a]', '-ac', '2', '-ar', '44100', '-t', String(s.dur), file);
  try {
    await run(FFMPEG, args);
    return await importFile(pid, file, { name: `${s.title}.wav`, source: 'sfx' });
  } catch (e) {
    fs.rm(file, { force: true }, () => {});
    throw e;
  }
}

/** Найти смены сцен в видео. Возвращает секунды исходника, где начинается новый план. */
export async function detectScenes(pid, assetId, { threshold = 0.3 } = {}) {
  const entry = assetPaths(pid, assetId);
  if (entry.kind !== 'video') throw Object.assign(new Error('смены сцен ищутся только в видео'), { status: 400 });
  const th = Math.min(0.9, Math.max(0.05, Number(threshold) || 0.3));
  const { stderr } = await run(FFMPEG, ['-hide_banner', '-nostats', '-i', entry.playPath || entry.path, '-an', '-vf', `scale=320:-2,select='gt(scene,${th})',showinfo`, '-f', 'null', '-'], { collectStdout: false });
  const times = [];
  for (const line of stderr.split('\n')) {
    const m = /pts_time:([\d.]+)/.exec(line);
    if (m && line.includes('showinfo')) times.push(Math.round(Number(m[1]) * 1000) / 1000);
  }
  // совсем близкие срабатывания (вспышка, быстрый переход) считаем одной сменой
  return times.filter((t, i) => i === 0 || t - times[i - 1] > 0.3);
}

/** Сохранить кадр видео картинкой и добавить её в медиа проекта — для стоп-кадра. @returns asset */
export async function grabFrame(pid, assetId, time) {
  const entry = assetPaths(pid, assetId);
  if (entry.kind !== 'video') throw Object.assign(new Error('стоп-кадр берётся из видео'), { status: 400 });
  const dir = ensureProjectDirs(pid);
  const t = Math.max(0, Number(time) || 0);
  const file = path.join(dir, 'media', `${uid('f')}_frame.png`);
  try {
    await run(FFMPEG, ['-y', '-v', 'error', '-ss', t.toFixed(3), '-i', entry.playPath || entry.path, '-frames:v', '1', file]);
    const stem = path.basename(entry.name || 'видео').replace(/\.[a-z0-9]{1,5}$/i, '');
    return await importFile(pid, file, { name: `${stem} — кадр ${t.toFixed(2)} с.png`, source: 'frame' });
  } catch (e) {
    fs.rm(file, { force: true }, () => {});
    throw e;
  }
}
