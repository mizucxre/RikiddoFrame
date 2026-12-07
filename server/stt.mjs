// Распознавание речи (Whisper) прямо на компьютере: расшифровка со временем каждого слова.
// Модель скачивается один раз в папку data/models и дальше работает без интернета.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, projectDir, readJson, readSettings, safeId, writeJson } from './paths.mjs';
import { FFMPEG, assetPaths } from './media.mjs';

const MODELS = {
  fast: { id: 'onnx-community/whisper-base_timestamped', mb: 75, title: 'Быстрая' },
  accurate: { id: 'onnx-community/whisper-small_timestamped', mb: 240, title: 'Точная' },
};
export const LANGUAGES = {
  russian: 'Русский', english: 'English', kazakh: 'Қазақша', ukrainian: 'Українська', german: 'Deutsch',
  spanish: 'Español', french: 'Français', turkish: 'Türkçe', chinese: '中文', japanese: '日本語',
};
const MAX_SECONDS = 3 * 3600;

const pipes = new Map();
const listeners = new Set();
export const onSttNote = (fn) => listeners.add(fn);
const note = (key, text) => listeners.forEach((fn) => fn(key, text));

function loadPipe(quality, key) {
  const model = MODELS[quality] ?? MODELS.fast;
  if (!pipes.has(model.id)) {
    pipes.set(
      model.id,
      (async () => {
        const { pipeline, env } = await import('@huggingface/transformers');
        env.cacheDir = path.join(DATA_DIR, 'models');
        env.allowLocalModels = false;
        let shown = -1;
        return pipeline('automatic-speech-recognition', model.id, {
          dtype: 'q8',
          device: 'cpu',
          progress_callback: (p) => {
            if (p.status !== 'progress' || !String(p.file ?? '').endsWith('.onnx')) return;
            const pct = Math.floor(p.progress ?? 0);
            if (pct !== shown && pct % 5 === 0) {
              shown = pct;
              note(key, `скачиваю модель распознавания: ${pct}%`);
            }
          },
        });
      })().catch((e) => {
        pipes.delete(model.id);
        throw new Error(`не удалось загрузить модель распознавания: ${e.message}`);
      }),
    );
  }
  return pipes.get(model.id);
}

function decode16k(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], { windowsHide: true });
    const chunks = [];
    let size = 0;
    child.stdout.on('data', (d) => {
      size += d.length;
      if (size > MAX_SECONDS * 16000 * 4) child.kill();
      else chunks.push(d);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (size > MAX_SECONDS * 16000 * 4) return reject(Object.assign(new Error('запись длиннее трёх часов — распознавайте частями'), { status: 400 }));
      if (code !== 0 && !chunks.length) return reject(new Error('не удалось прочитать звук'));
      const buf = Buffer.concat(chunks);
      // копируем в собственный буфер: Float32Array требует выравнивания по 4 байта
      const out = new Float32Array(Math.floor(buf.length / 4));
      new Uint8Array(out.buffer).set(buf.subarray(0, out.length * 4));
      resolve(out);
    });
  });
}

let queue = Promise.resolve();

/**
 * Расшифровать звук медиафайла. Возвращает слова со временем в секундах исходника.
 * Результат кладётся в кэш проекта: повторный запрос мгновенный.
 */
export function transcribe(pid, assetId, opts = {}) {
  safeId(pid);
  safeId(assetId);
  // язык и модель, если не заданы явно, берутся из настроек пользователя
  const saved = readSettings();
  const language = opts.language || saved.sttLanguage || 'russian';
  const quality = opts.quality || saved.sttQuality || 'fast';
  const lang = LANGUAGES[language] ? language : 'russian';
  const q = MODELS[quality] ? quality : 'fast';
  const cacheFile = path.join(projectDir(pid), 'cache', `${assetId}.stt.${q}.${lang}.json`);
  const cached = readJson(cacheFile, null);
  if (cached?.words) return Promise.resolve(cached);
  const key = `stt:${assetId}`;
  // по одной расшифровке за раз: модель занимает все ядра
  const job = queue.then(async () => {
    const entry = assetPaths(pid, assetId);
    note(key, 'готовлю звук');
    const audio = await decode16k(entry.playPath || entry.path);
    if (audio.length < 1600) return { language: lang, quality: q, words: [], text: '' };
    const asr = await loadPipe(q, key);
    note(key, `распознаю речь (${Math.round(audio.length / 16000)} с)`);
    const out = await asr(audio, { return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5, language: lang, task: 'transcribe' });
    const words = [];
    for (const c of out.chunks ?? []) {
      const w = String(c.text ?? '').trim();
      const t0 = Number(c.timestamp?.[0]);
      if (!w || !Number.isFinite(t0)) continue;
      const t1 = Number.isFinite(Number(c.timestamp?.[1])) ? Number(c.timestamp[1]) : t0 + 0.3;
      words.push({ w, t0: Math.round(t0 * 1000) / 1000, t1: Math.round(Math.max(t1, t0 + 0.04) * 1000) / 1000 });
    }
    const result = { language: lang, quality: q, words, text: String(out.text ?? '').trim() };
    writeJson(cacheFile, result);
    return result;
  });
  queue = job.catch(() => {});
  return job;
}

export function sttInfo() {
  return {
    languages: Object.entries(LANGUAGES).map(([id, title]) => ({ id, title })),
    qualities: Object.entries(MODELS).map(([id, m]) => ({ id, title: m.title, mb: m.mb })),
  };
}
