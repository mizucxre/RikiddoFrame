// Генерация картинок по описанию. Три пути, по порядку:
//  — аккаунт ChatGPT (встроенный генератор Codex) — без ключа и доплат, но есть не у всех моделей;
//  — ключ OpenAI, если пользователь его задал;
//  — бесплатный сервис Pollinations, если пользователь его включил: без ключа, но с водяным знаком,
//    небольшим разрешением и паузой между картинками.
import fs from 'node:fs';
import path from 'node:path';
import { ensureProjectDirs, patchSettings, readSettings, uid } from './paths.mjs';
import { importFile } from './media.mjs';
import * as codex from './ai/codex.mjs';

const ASPECTS = {
  portrait: { size: '1024x1536', w: 720, h: 1280, words: 'vertical 9:16 portrait orientation' },
  landscape: { size: '1536x1024', w: 1280, h: 720, words: 'horizontal 16:9 landscape orientation' },
  square: { size: '1024x1024', w: 1024, h: 1024, words: 'square 1:1 format' },
};
/** Сколько помнить, что у моделей аккаунта нет генератора: проверять заново при каждой картинке — это минута ожидания */
const NO_TOOL_TTL = 24 * 3600 * 1000;

export async function imageStatus() {
  const s = readSettings();
  const loggedIn = codex.hasCodex() && (await codex.status().catch(() => null))?.loggedIn === true;
  const noTool = Boolean(s.imageNoToolAt && Date.now() - s.imageNoToolAt < NO_TOOL_TTL);
  const chatgpt = loggedIn && !noTool;
  const openai = Boolean(s.openaiApiKey);
  const free = s.freeImages === true;
  return { chatgpt, chatgptNoTool: loggedIn && noTool, openai, free, ready: chatgpt || openai || free };
}

async function viaOpenAI(key, prompt, size, file) {
  const res = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-image-1', prompt, size, n: 1 }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`OpenAI: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const b64 = data?.data?.[0]?.b64_json;
  if (!b64) throw new Error('OpenAI не вернул картинку');
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
}

/** Бесплатный сервис: одна картинка примерно раз в 45 секунд, поэтому отказ «подождите» пережидаем */
async function viaPollinations(prompt, a, file) {
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.slice(0, 900))}?width=${a.w}&height=${a.h}&nologo=true&seed=${Math.floor(Math.random() * 1e6)}`;
  let last = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
    const type = res.headers.get('content-type') || '';
    if (res.ok && type.startsWith('image/')) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 2000) throw new Error('бесплатный генератор вернул пустую картинку');
      fs.writeFileSync(file, buf);
      return;
    }
    last = (await res.text().catch(() => '')).slice(0, 200);
    if (res.status !== 402 && res.status !== 429 && res.status !== 503) break;
    const wait = Number(/after (\d+)s/i.exec(last)?.[1]) || 15;
    await new Promise((r) => setTimeout(r, Math.min(60, wait + 2) * 1000));
  }
  throw new Error(`бесплатный генератор картинок не ответил${last ? `: ${last.replace(/\s+/g, ' ').slice(0, 140)}` : ''}`);
}

/**
 * Нарисовать картинку и добавить её в медиа проекта.
 * @returns asset
 */
export async function generateImage(pid, { prompt, aspect, name } = {}) {
  const text = String(prompt ?? '').replace(/\s+/g, ' ').trim();
  if (!text) throw Object.assign(new Error('опишите, что нарисовать'), { status: 400 });
  if (text.length > 4000) throw Object.assign(new Error('слишком длинное описание картинки'), { status: 400 });
  const a = ASPECTS[aspect] ?? ASPECTS.landscape;
  const status = await imageStatus();
  if (!status.ready) {
    const why = status.chatgptNoTool
      ? 'у моделей вашего аккаунта ChatGPT сейчас нет генератора картинок'
      : 'картинки рисует ChatGPT — войдите в его аккаунт в панели AI';
    throw Object.assign(new Error(`${why}. Другие способы: ключ OpenAI или бесплатный генератор — включается в «Медиа» → «Добавить» → «Нарисовать картинку»`), { status: 400 });
  }
  const dir = ensureProjectDirs(pid);
  const title = (name || text.slice(0, 48)).replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim() || 'картинка';
  const stem = path.join(dir, 'media', `${uid('img')}_image`);
  let lastError = null;

  if (status.chatgpt) {
    // у Codex своя рабочая папка — пустая, чтобы он не видел файлов проекта
    const work = path.join(dir, 'cache', uid('gen'));
    fs.mkdirSync(work, { recursive: true });
    try {
      const made = await codex.generateImage(work, `${text}. Format: ${a.words}.`);
      const ext = path.extname(made).toLowerCase() || '.png';
      fs.copyFileSync(made, `${stem}${ext}`);
      return await importFile(pid, `${stem}${ext}`, { name: `${title}${ext}`, source: 'generated' });
    } catch (e) {
      lastError = e;
      if (e.noTool) patchSettings({ imageNoToolAt: Date.now() });
    } finally {
      fs.rm(work, { recursive: true, force: true }, () => {});
    }
  }
  if (status.openai) {
    await viaOpenAI(readSettings().openaiApiKey, text, a.size, `${stem}.png`);
    return importFile(pid, `${stem}.png`, { name: `${title}.png`, source: 'generated' });
  }
  if (status.free) {
    await viaPollinations(text, a, `${stem}.jpg`);
    return importFile(pid, `${stem}.jpg`, { name: `${title}.jpg`, source: 'generated' });
  }
  throw lastError?.noTool
    ? Object.assign(new Error('у моделей вашего аккаунта ChatGPT сейчас нет генератора картинок. Другие способы: ключ OpenAI или бесплатный генератор — включается в «Медиа» → «Добавить» → «Нарисовать картинку»'), { status: 400 })
    : lastError ?? new Error('не удалось нарисовать картинку');
}
