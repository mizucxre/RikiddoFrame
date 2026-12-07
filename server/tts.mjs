// Озвучка текста. По умолчанию — Piper: бесплатный нейросетевой синтез, работает без интернета
// (движок и голоса скачиваются один раз). По ключу подключаются облачные голоса OpenAI и ElevenLabs.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { DATA_DIR, ensureProjectDirs, readSettings, uid } from './paths.mjs';
import { importFile } from './media.mjs';

const TTS_DIR = path.join(DATA_DIR, 'tts');
const PIPER_DIR = path.join(TTS_DIR, 'piper');
const VOICES_DIR = path.join(TTS_DIR, 'voices');
const PIPER_EXE = path.join(PIPER_DIR, process.platform === 'win32' ? 'piper.exe' : 'piper');
const PIPER_URL = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip';
const VOICE_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';

const PIPER_VOICES = [
  { id: 'ru-dmitri', title: 'Дмитрий', lang: 'ru', about: 'мужской, спокойный', file: 'ru/ru_RU/dmitri/medium/ru_RU-dmitri-medium', mb: 63 },
  { id: 'ru-irina', title: 'Ирина', lang: 'ru', about: 'женский, ровный', file: 'ru/ru_RU/irina/medium/ru_RU-irina-medium', mb: 63 },
  { id: 'ru-denis', title: 'Денис', lang: 'ru', about: 'мужской, бодрый', file: 'ru/ru_RU/denis/medium/ru_RU-denis-medium', mb: 63 },
  { id: 'ru-ruslan', title: 'Руслан', lang: 'ru', about: 'мужской, низкий', file: 'ru/ru_RU/ruslan/medium/ru_RU-ruslan-medium', mb: 63 },
  { id: 'en-ryan', title: 'Ryan', lang: 'en', about: 'английский, мужской', file: 'en/en_US/ryan/high/en_US-ryan-high', mb: 121 },
  { id: 'en-amy', title: 'Amy', lang: 'en', about: 'английский, женский', file: 'en/en_US/amy/medium/en_US-amy-medium', mb: 63 },
  { id: 'en-lessac', title: 'Lessac', lang: 'en', about: 'английский, женский, дикторский', file: 'en/en_US/lessac/high/en_US-lessac-high', mb: 114 },
  // голоса для дубляжа на другие языки
  { id: 'kk-issai', title: 'Қазақша', lang: 'kk', about: 'казахский', file: 'kk/kk_KZ/issai/high/kk_KZ-issai-high', mb: 122 },
  { id: 'uk-tts', title: 'Українська', lang: 'uk', about: 'украинский', file: 'uk/uk_UA/ukrainian_tts/medium/uk_UA-ukrainian_tts-medium', mb: 73 },
  { id: 'de-thorsten', title: 'Thorsten', lang: 'de', about: 'немецкий, мужской', file: 'de/de_DE/thorsten/medium/de_DE-thorsten-medium', mb: 60 },
  { id: 'es-davefx', title: 'Dave', lang: 'es', about: 'испанский, мужской', file: 'es/es_ES/davefx/medium/es_ES-davefx-medium', mb: 60 },
  { id: 'fr-siwis', title: 'Siwis', lang: 'fr', about: 'французский, женский', file: 'fr/fr_FR/siwis/medium/fr_FR-siwis-medium', mb: 60 },
  { id: 'tr-dfki', title: 'Dfki', lang: 'tr', about: 'турецкий, мужской', file: 'tr/tr_TR/dfki/medium/tr_TR-dfki-medium', mb: 60 },
  { id: 'zh-huayan', title: 'Huayan', lang: 'zh', about: 'китайский, женский', file: 'zh/zh_CN/huayan/medium/zh_CN-huayan-medium', mb: 60 },
];
const OPENAI_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];

const voiceFiles = (v) => {
  const base = path.join(VOICES_DIR, path.basename(v.file));
  return { onnx: `${base}.onnx`, json: `${base}.onnx.json` };
};
const voiceInstalled = (v) => {
  const f = voiceFiles(v);
  return fs.existsSync(f.onnx) && fs.existsSync(f.json);
};

let elevenCache = { at: 0, voices: [] };
async function elevenVoices(key) {
  if (Date.now() - elevenCache.at < 10 * 60 * 1000) return elevenCache.voices;
  try {
    const res = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const data = await res.json();
    elevenCache = { at: Date.now(), voices: (data.voices ?? []).map((v) => ({ id: `eleven:${v.voice_id}`, title: v.name, about: [v.labels?.gender, v.labels?.accent, v.labels?.description].filter(Boolean).join(', ') })) };
    return elevenCache.voices;
  } catch {
    return [];
  }
}

export async function listVoices() {
  const s = readSettings();
  const voices = PIPER_VOICES.map((v) => ({ id: v.id, engine: 'piper', title: v.title, lang: v.lang, about: v.about, installed: voiceInstalled(v), mb: v.mb }));
  if (s.openaiApiKey) for (const name of OPENAI_VOICES) voices.push({ id: `openai:${name}`, engine: 'openai', title: name[0].toUpperCase() + name.slice(1), lang: 'multi', about: 'OpenAI, любой язык', installed: true });
  if (s.elevenlabsApiKey) for (const v of await elevenVoices(s.elevenlabsApiKey)) voices.push({ ...v, engine: 'elevenlabs', lang: 'multi', installed: true });
  return {
    voices,
    engines: { piper: fs.existsSync(PIPER_EXE), openai: Boolean(s.openaiApiKey), elevenlabs: Boolean(s.elevenlabsApiKey) },
    defaultVoice: s.ttsVoice || 'ru-dmitri',
  };
}

async function download(url, file) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15 * 60 * 1000) });
  if (!res.ok) throw new Error(`не удалось скачать ${path.basename(file)}: сервер ответил ${res.status}`);
  const tmp = `${file}.part`;
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  fs.renameSync(tmp, file);
}

function runQuiet(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, ...opts });
    let err = '';
    child.stderr?.on('data', (d) => (err = (err + d).slice(-2000)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)}: ${err.trim().split('\n').slice(-2).join(' ') || `код ${code}`}`))));
    if (opts.input !== undefined) child.stdin.end(opts.input);
  });
}

let piperSetup = null;
function ensurePiper() {
  if (fs.existsSync(PIPER_EXE)) return Promise.resolve();
  if (process.platform !== 'win32') return Promise.reject(new Error('встроенные голоса пока работают только в Windows'));
  piperSetup ??= (async () => {
    fs.mkdirSync(TTS_DIR, { recursive: true });
    const zip = path.join(TTS_DIR, 'piper.zip');
    await download(PIPER_URL, zip);
    // в Windows 10+ есть tar, который умеет распаковывать zip; архив содержит папку piper/
    await runQuiet('tar', ['-xf', zip, '-C', TTS_DIR]);
    fs.rmSync(zip, { force: true });
    if (!fs.existsSync(PIPER_EXE)) throw new Error('движок озвучки распаковался не полностью');
  })().finally(() => (piperSetup = null));
  return piperSetup;
}

const voiceSetup = new Map();
function ensureVoice(v) {
  if (voiceInstalled(v)) return Promise.resolve();
  if (!voiceSetup.has(v.id)) {
    voiceSetup.set(
      v.id,
      (async () => {
        fs.mkdirSync(VOICES_DIR, { recursive: true });
        const f = voiceFiles(v);
        await download(`${VOICE_BASE}${v.file}.onnx.json`, f.json);
        await download(`${VOICE_BASE}${v.file}.onnx`, f.onnx);
      })().finally(() => voiceSetup.delete(v.id)),
    );
  }
  return voiceSetup.get(v.id);
}

const clean = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/**
 * Озвучить текст и добавить запись в медиа проекта.
 * @returns asset
 */
export async function speak(pid, { text, voice, speed = 1, instructions, name, allowDownload = false }) {
  const input = clean(text);
  if (!input) throw Object.assign(new Error('нет текста для озвучки'), { status: 400 });
  if (input.length > 6000) throw Object.assign(new Error('слишком длинный текст — озвучивайте кусками до 6000 знаков'), { status: 400 });
  const s = readSettings();
  const id = String(voice || s.ttsVoice || 'ru-dmitri');
  const rate = Math.min(2, Math.max(0.5, Number(speed) || 1));
  const dir = ensureProjectDirs(pid);
  const title = (name || `Озвучка — ${input.slice(0, 40)}`).replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim();
  const stem = path.join(dir, 'media', `${uid('tts')}_voice`);

  if (id.startsWith('openai:')) {
    if (!s.openaiApiKey) throw Object.assign(new Error('не задан ключ OpenAI для озвучки'), { status: 400 });
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { authorization: `Bearer ${s.openaiApiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: id.slice(7), input, response_format: 'mp3', speed: rate, ...(instructions ? { instructions: String(instructions) } : {}) }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) throw new Error(`OpenAI: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const file = `${stem}.mp3`;
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
    return importFile(pid, file, { name: `${title}.mp3`, source: 'tts' });
  }

  if (id.startsWith('eleven:')) {
    if (!s.elevenlabsApiKey) throw Object.assign(new Error('не задан ключ ElevenLabs для озвучки'), { status: 400 });
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(id.slice(7))}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'xi-api-key': s.elevenlabsApiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ text: input, model_id: 'eleven_multilingual_v2', voice_settings: { speed: Math.min(1.2, Math.max(0.7, rate)) } }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) throw new Error(`ElevenLabs: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const file = `${stem}.mp3`;
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
    return importFile(pid, file, { name: `${title}.mp3`, source: 'tts' });
  }

  const v = PIPER_VOICES.find((x) => x.id === id);
  if (!v) throw Object.assign(new Error(`нет голоса "${id}". Доступные: ${PIPER_VOICES.map((x) => x.id).join(', ')}`), { status: 400 });
  const needMb = (fs.existsSync(PIPER_EXE) ? 0 : 22) + (voiceInstalled(v) ? 0 : v.mb);
  if (needMb && !allowDownload) {
    throw Object.assign(new Error(`голос «${v.title}» ещё не скачан (${needMb} МБ)`), { status: 409, needDownload: needMb });
  }
  await ensurePiper();
  await ensureVoice(v);
  const file = `${stem}.wav`;
  await runQuiet(PIPER_EXE, ['--model', voiceFiles(v).onnx, '--output_file', file, '--length_scale', (1 / rate).toFixed(3), '--sentence_silence', '0.25'], { cwd: PIPER_DIR, input: `${input}\n` });
  if (!fs.existsSync(file) || fs.statSync(file).size < 1000) throw new Error('движок озвучки не выдал звук');
  return importFile(pid, file, { name: `${title}.wav`, source: 'tts' });
}
