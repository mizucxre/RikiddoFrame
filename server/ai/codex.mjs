// ChatGPT по входу в аккаунт: через установленный Codex CLI (codex login).
// Codex подключается к инструментам редактора как к MCP-серверу.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DATA_DIR, WORK_DIR, patchSettings, readSettings } from '../paths.mjs';
import { SYSTEM_PROMPT } from './prompt.mjs';
import { gatewayProblem } from './claude.mjs';

let entry; // undefined — не искали

/**
 * Найти codex: возвращает {cmd, pre, env} для запуска без оболочки.
 * В Windows запускаем сам codex.exe, а не его js-обёртку: обёртка стартует программу без флага
 * «скрыть окно», и у оконного приложения из-за этого на каждый запрос выскакивает консоль.
 */
function findCodex() {
  if (entry !== undefined) return entry;
  entry = null;
  const candidates = [];
  if (process.platform === 'win32') {
    if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'npm'));
    for (const dir of (process.env.PATH || '').split(path.delimiter)) if (dir && fs.existsSync(path.join(dir, 'codex.cmd'))) candidates.push(dir);
    const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
    const platformPkg = process.arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64';
    for (const dir of candidates) {
      const root = path.join(dir, 'node_modules', '@openai', 'codex');
      for (const vendor of [path.join(root, 'node_modules', '@openai', platformPkg, 'vendor'), path.join(dir, 'node_modules', '@openai', platformPkg, 'vendor'), path.join(root, 'vendor')]) {
        const exe = path.join(vendor, triple, 'bin', 'codex.exe');
        if (fs.existsSync(exe)) {
          entry = { cmd: exe, pre: [], env: { CODEX_MANAGED_PACKAGE_ROOT: root, CODEX_MANAGED_BY_NPM: '1' } };
          return entry;
        }
      }
    }
    for (const dir of candidates) {
      const js = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (fs.existsSync(js)) {
        // запасной путь через обёртку; внутри Electron просим его вести себя как обычный Node
        entry = { cmd: process.execPath, pre: [js], env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} };
        return entry;
      }
    }
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (dir && fs.existsSync(path.join(dir, 'codex.exe'))) {
        entry = { cmd: path.join(dir, 'codex.exe'), pre: [] };
        return entry;
      }
    }
  } else {
    const r = spawnSync('which', ['codex'], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) entry = { cmd: r.stdout.trim(), pre: [] };
  }
  return entry;
}

function capture(args, timeoutMs = 30000) {
  const c = findCodex();
  return new Promise((resolve) => {
    if (!c) return resolve({ code: -1, out: '' });
    let out = '';
    const child = spawn(c.cmd, [...c.pre, ...args], { windowsHide: true, env: { ...process.env, ...(c.env ?? {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', () => resolve({ code: -1, out }));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

let catalogCache = null;
/** Все модели аккаунта, включая скрытые из списка выбора */
async function catalog() {
  if (catalogCache) return catalogCache;
  const { code, out } = await capture(['debug', 'models']);
  try {
    if (code !== 0) throw new Error('no catalog');
    const j = JSON.parse(out.slice(out.indexOf('{')));
    const list = (j.models ?? []).map((m) => ({ id: m.slug, title: m.display_name || m.slug, listed: m.visibility === 'list' }));
    if (list.length) catalogCache = list;
    return list;
  } catch {
    return [];
  }
}
async function models() {
  return (await catalog()).filter((m) => m.listed).map(({ id, title }) => ({ id, title }));
}

export async function status() {
  const base = { id: 'codex', title: 'ChatGPT', hint: 'Вход через аккаунт ChatGPT (нужен установленный Codex CLI)' };
  if (!findCodex()) {
    return { ...base, available: false, loggedIn: false, models: [], detail: 'Codex CLI не установлен: npm install -g @openai/codex' };
  }
  const { out } = await capture(['login', 'status'], 15000);
  const loggedIn = /logged in/i.test(out) && !/not logged in/i.test(out);
  const list = loggedIn ? await models() : [];
  return { ...base, available: true, loggedIn, models: list.length ? list : [{ id: '', title: 'По умолчанию' }], detail: loggedIn ? out.trim().split('\n')[0] : 'вход не выполнен' };
}

export function login() {
  const c = findCodex();
  if (!c) throw new Error('Codex CLI не установлен');
  if (process.platform !== 'win32') {
    spawn(c.cmd, [...c.pre, 'login'], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const script = path.join(DATA_DIR, 'login-chatgpt.cmd');
  const line = [c.cmd, ...c.pre, 'login'].map((x) => `"${x}"`).join(' ');
  fs.writeFileSync(script, `@echo off\r\nchcp 65001 >nul\r\ntitle RikiddoFrame: вход в ChatGPT\r\n${line}\r\necho.\r\necho Готово. Окно можно закрыть и вернуться в редактор.\r\npause >nul\r\n`);
  spawn('cmd.exe', ['/c', 'start', '', script], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

export const hasCodex = () => Boolean(findCodex());

/** Один запуск Codex с просьбой нарисовать картинку. Возвращает путь к файлу или причину, почему его нет. */
async function drawOnce(c, dir, prompt, model, timeoutMs) {
  const started = Date.now() - 2000;
  const task = [
    'Use your built-in image generation tool to create exactly one image and save it as a PNG file in the current working directory.',
    'Do not call the OpenAI API, do not ask for an API key, do not draw the picture with code and do not just describe it.',
    'If you have no built-in image generation tool in this session, reply with exactly: NO_IMAGE_TOOL',
    `Image description: ${prompt}`,
  ].join(' ');
  const args = [...c.pre, 'exec', '--json', '--skip-git-repo-check', '-s', 'workspace-write', '-C', dir];
  if (model) args.push('-m', model);
  args.push('-');
  const out = await new Promise((resolve, reject) => {
    const child = spawn(c.cmd, args, { windowsHide: true, env: { ...process.env, ...(c.env ?? {}) } });
    let text = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => (text = (text + d).slice(-400_000)));
    child.stderr.on('data', (d) => (text = (text + d).slice(-400_000)));
    child.on('error', reject);
    child.on('close', () => {
      clearTimeout(timer);
      resolve(text);
    });
    child.stdin.end(task);
  });
  const fresh = (file) => {
    try {
      const st = fs.statSync(file);
      return st.isFile() && st.size > 2000 && st.mtimeMs >= started;
    } catch {
      return false;
    }
  };
  const isImage = (f) => /\.(png|jpe?g|webp)$/i.test(f);
  // 1) файл в рабочей папке; 2) путь, который Codex назвал в ответе (он может сохранить картинку у себя)
  const local = fs.readdirSync(dir).filter(isImage).map((f) => path.join(dir, f)).filter(fresh);
  const named = [...out.matchAll(/[A-Za-z]:(?:\\\\|\\|\/)[^"'<>|\r\n*?]+?\.(?:png|jpe?g|webp)/gi)].map((m) => m[0].replace(/\\\\/g, '\\')).filter(fresh);
  const file = [...local, ...named].sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  if (file) return { file };
  const said = out
    .split('\n')
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((e) => e?.item?.type === 'agent_message' && e.item.text)
    .map((e) => String(e.item.text))
    .pop();
  const failed = /"type":"(turn\.failed|error)"/.test(out);
  // noTool — модель сама ответила, что рисовать ей нечем; failed — запрос не прошёл (сеть, модель недоступна аккаунту)
  return { said, noTool: Boolean(said) && /NO_IMAGE_TOOL|tool (is|isn.t|is not|was) (not )?(available|unavailable)|no built-in image/i.test(said), failed: failed || !said };
}

/**
 * Нарисовать картинку встроенным генератором Codex — за счёт подписки ChatGPT, без ключа.
 * Генератор есть не у всех моделей аккаунта (у «быстрых» его нет), поэтому модели перебираются,
 * а подошедшая запоминается в настройках. Codex сохраняет файл в папку dir; возвращается путь к нему.
 */
export async function generateImage(dir, prompt, { timeoutMs = 8 * 60 * 1000 } = {}) {
  const c = findCodex();
  if (!c) throw new Error('Codex CLI не установлен');
  const known = readSettings().imageModel;
  const all = (await catalog()).map((m) => m.id).filter((id) => !/review/i.test(id));
  const order = [...new Set([known, ...all].filter(Boolean))].slice(0, 5);
  if (!order.length) order.push('');
  let last = '';
  let tried = 0, refused = 0;
  for (const model of order) {
    const r = await drawOnce(c, dir, prompt, model, timeoutMs);
    if (r.file) {
      if (model && model !== known) patchSettings({ imageModel: model });
      return r.file;
    }
    last = r.said || last;
    // модель умеет рисовать, но картинку не дала (например, из-за содержания) — другие не помогут
    if (r.noTool) refused++;
    else if (!r.failed) break;
    tried++;
  }
  // «генератора нет» — только если так ответила хотя бы одна модель, а остальные не сработали вовсе
  const noTool = refused > 0 && tried === order.length;
  throw Object.assign(new Error(noTool ? 'у моделей этого аккаунта ChatGPT нет встроенного генератора картинок' : `ChatGPT не вернул картинку: ${last.slice(0, 240)}`), { noTool });
}

/** Экономия токенов: без этих возможностей Codex каждый шаг запроса на несколько тысяч токенов легче */
const LEAN = ['apps', 'plugins', 'remote_plugin', 'browser_use', 'browser_use_external', 'computer_use', 'multi_agent', 'goals', 'skill_search', 'tool_suggest', 'image_generation', 'sleep_tool', 'in_app_browser'].flatMap((f) => ['--disable', f]);

/**
 * Codex через сторонний шлюз (AgentRouter) — для моделей, у которых есть только формат OpenAI.
 * Свой CODEX_HOME: вход пользователя в ChatGPT и его история туда не попадают.
 */
function gatewayArgs(gateway) {
  return [
    '-c', 'model_provider="rikiddo_gateway"',
    '-c', `model_providers.rikiddo_gateway.name="${gateway.title}"`,
    '-c', `model_providers.rikiddo_gateway.base_url="${gateway.baseUrl.replace(/\/+$/, '')}/v1"`,
    '-c', 'model_providers.rikiddo_gateway.env_key="RIKIDDO_GATEWAY_KEY"',
    '-c', 'model_providers.rikiddo_gateway.wire_api="responses"',
    '-c', 'model_providers.rikiddo_gateway.request_max_retries=2',
    '-c', 'model_providers.rikiddo_gateway.stream_max_retries=2',
  ];
}

export function run({ text, model, sessionId, mcpUrl, web, signal, emit, gateway }) {
  const c = findCodex();
  if (!c) return Promise.reject(new Error('Codex CLI не установлен'));
  // поиск в интернете у Codex — серверный инструмент OpenAI, через шлюз он не работает
  const webMode = web && !gateway ? 'live' : 'disabled';
  const args = [
    ...c.pre, 'exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '-C', WORK_DIR,
    '-c', `mcp_servers.rikiddo.url="${mcpUrl}"`,
    '-c', 'mcp_servers.rikiddo.tool_timeout_sec=300',
    // инструменты редактора не требуют подтверждения в Codex: опасные действия подтверждает сам редактор
    '-c', 'mcp_servers.rikiddo.default_tools_approval_mode="approve"',
    '-c', 'mcp_servers.rikiddo.startup_timeout_sec=30',
    '-c', `web_search="${webMode}"`,
    ...(gateway ? gatewayArgs(gateway) : []),
    ...LEAN,
  ];
  if (model) args.push('-m', model);
  if (sessionId) args.push('resume', sessionId);
  args.push('-');
  // у Codex нет отдельного системного промпта для exec — кладём правила в первое сообщение беседы
  const prompt = sessionId ? text : `<instructions>\n${SYSTEM_PROMPT}\n\nДля работы с проектом используй только инструменты MCP-сервера rikiddo. Команды оболочки и файлы на диске не трогай.\n</instructions>\n\n${text}`;

  return new Promise((resolve, reject) => {
    let env = { ...process.env, ...(c.env ?? {}) };
    if (gateway) {
      fs.mkdirSync(gateway.configDir, { recursive: true });
      env = { ...env, CODEX_HOME: gateway.configDir, RIKIDDO_GATEWAY_KEY: gateway.token };
      delete env.OPENAI_API_KEY;
    }
    const child = spawn(c.cmd, args, { windowsHide: true, env });
    let nextSession = sessionId;
    let usage;
    let failure = null;
    let buf = '';
    let stderr = '';
    let sawText = false;
    const onAbort = () => child.kill();
    signal.addEventListener('abort', onAbort);

    const handle = (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === 'thread.started') nextSession = ev.thread_id;
      else if (ev.type === 'turn.completed') {
        usage = { input: ev.usage?.input_tokens, output: ev.usage?.output_tokens, cached: ev.usage?.cached_input_tokens };
        // переподключения по дороге — не провал, если ход в итоге завершился
        failure = null;
      }
      else if (ev.type === 'turn.failed') failure = ev.error?.message || 'ход не удался';
      else if (ev.type === 'error' && !/^Reconnecting/i.test(ev.message || '')) failure = ev.message || failure;
      else if (ev.type === 'item.started' || ev.type === 'item.completed') {
        const it = ev.item ?? {};
        const done = ev.type === 'item.completed';
        if (it.type === 'agent_message' && done && it.text) {
          emit({ ev: 'text', text: (sawText ? '\n\n' : '') + it.text });
          sawText = true;
        } else if (it.type === 'web_search') {
          if (!done) emit({ ev: 'tool', id: it.id, name: 'WebSearch', input: { query: it.query } });
          else {
            emit({ ev: 'tool', id: it.id, name: 'WebSearch', input: { query: it.query } });
            emit({ ev: 'tool_done', id: it.id, error: false });
          }
        } else if (it.type === 'command_execution') {
          if (!done) emit({ ev: 'tool', id: it.id, name: 'Shell', input: { command: it.command } });
          else emit({ ev: 'tool_done', id: it.id, error: it.exit_code !== 0 && it.exit_code !== undefined });
        } else if (it.type === 'mcp_tool_call' && done && it.status === 'failed' && it.server !== 'rikiddo') {
          emit({ ev: 'notice', text: `инструмент ${it.tool} не сработал` });
        }
      }
    };

    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) handle(line);
      }
    });
    child.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-1500);
    });
    child.on('error', (e) => {
      signal.removeEventListener('abort', onAbort);
      reject(e);
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (buf.trim()) handle(buf.trim());
      if (signal.aborted) return resolve({ sessionId: nextSession, usage, aborted: true });
      if (failure) return reject(new Error((gateway && gatewayProblem(gateway, failure)) || failure));
      if (code !== 0) return reject(new Error(stderr.trim().split('\n').slice(-2).join(' ') || `codex завершился с кодом ${code}`));
      resolve({ sessionId: nextSession, usage });
    });
    child.stdin.end(prompt);
  });
}
