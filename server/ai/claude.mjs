// Claude по входу в аккаунт: Claude Agent SDK запускает Claude Code, который использует
// локальный вход пользователя (claude auth login). Встроенные инструменты выключены —
// агенту доступны только инструменты редактора и, по желанию, поиск в интернете.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { DATA_DIR, WORK_DIR } from '../paths.mjs';
import { SYSTEM_PROMPT } from './prompt.mjs';

const require = createRequire(import.meta.url);

export function claudeBinary() {
  try {
    const dir = path.dirname(require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`));
    const bin = path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude');
    return fs.existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
}

/** Окружение для дочернего Claude Code: без переменных чужой (родительской) сессии */
export function claudeEnv() {
  const insideHost = Boolean(process.env.CLAUDECODE || process.env.CLAUDE_CODE_HOST_SESSION_ID);
  const keepHost = process.env.RIKIDDO_KEEP_HOST_AUTH === '1';
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (insideHost && !keepHost && k !== 'CLAUDE_CODE_OAUTH_TOKEN' && /^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|CLAUDE_PID$|CLAUDE_PREVIEW_|ANTHROPIC_BASE_URL$)/.test(k)) continue;
    env[k] = v;
  }
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  return env;
}

function capture(bin, args, env, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(bin, args, { env, windowsHide: true });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve({ code: -1, out: '' }));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

export async function status() {
  const bin = claudeBinary();
  const base = {
    id: 'claude',
    title: 'Claude',
    hint: 'Вход через аккаунт Claude (подписка Pro или Max)',
    models: [
      { id: '', title: 'По умолчанию' },
      { id: 'opus', title: 'Opus' },
      { id: 'sonnet', title: 'Sonnet' },
      { id: 'haiku', title: 'Haiku' },
    ],
  };
  if (!bin) return { ...base, available: false, loggedIn: false, detail: 'не найден Claude Code — переустановите зависимости (npm install)' };
  const { out } = await capture(bin, ['auth', 'status'], claudeEnv());
  try {
    const j = JSON.parse(out);
    const who = [j.subscriptionType && `подписка ${j.subscriptionType}`, j.authMethod && j.authMethod !== 'none' && j.authMethod].filter(Boolean).join(', ');
    return { ...base, available: true, loggedIn: Boolean(j.loggedIn), detail: j.loggedIn ? who || 'вход выполнен' : 'вход не выполнен' };
  } catch {
    return { ...base, available: true, loggedIn: false, detail: 'не удалось проверить вход' };
  }
}

/** Открыть окно терминала со входом в аккаунт (браузер откроется сам) */
export function login() {
  const bin = claudeBinary();
  if (!bin) throw new Error('не найден Claude Code');
  if (process.platform !== 'win32') {
    spawn(bin, ['auth', 'login'], { env: claudeEnv(), detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const script = path.join(DATA_DIR, 'login-claude.cmd');
  fs.writeFileSync(script, `@echo off\r\nchcp 65001 >nul\r\ntitle RikiddoFrame: вход в Claude\r\n"${bin}" auth login\r\necho.\r\necho Готово. Окно можно закрыть и вернуться в редактор.\r\npause >nul\r\n`);
  spawn('cmd.exe', ['/c', 'start', '', script], { env: claudeEnv(), detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

const WEB_TOOLS = ['WebSearch', 'WebFetch'];

/**
 * Окружение Claude Code для работы через сторонний шлюз (OpenRouter, AgentRouter): свой адрес и ключ,
 * отдельная папка настроек — чтобы вход пользователя в аккаунт Claude никогда не ушёл на чужой сервер.
 */
function gatewayEnv(gateway, model) {
  const env = {};
  for (const [k, v] of Object.entries(claudeEnv())) {
    if (/^(ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN$|CLAUDE_CONFIG_DIR$)/.test(k)) continue;
    env[k] = v;
  }
  fs.mkdirSync(gateway.configDir, { recursive: true });
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: gateway.configDir,
    ANTHROPIC_BASE_URL: gateway.baseUrl,
    ANTHROPIC_AUTH_TOKEN: gateway.token,
    // пустая строка, а не отсутствие: иначе Claude Code может пойти за ключом к Anthropic
    ANTHROPIC_API_KEY: '',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_MAX_RETRIES: '2',
  });
  // фоновые запросы Claude Code (краткие сводки и т. п.) идут той же моделью — других у шлюза может не быть
  if (model) for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL']) env[k] = model;
  return env;
}

/** Понятное сообщение из ответа шлюза («нет канала для модели», «ключ не подошёл»…) */
export function gatewayProblem(gateway, text) {
  const t = String(text || '');
  if (/无可用渠道|no available channel|model.*not (found|available|exist)|No endpoints found/i.test(t)) return `модель недоступна у ${gateway.title} — выберите другую в настройках AI`;
  if (/unauthorized client/i.test(t)) return `${gateway.title} не принял запрос от этой программы`;
  if (/401|invalid.*key|unauthori[sz]ed|authentication/i.test(t)) return `ключ ${gateway.title} не подошёл — проверьте его в настройках AI`;
  if (/Budget pool quota/i.test(t)) return `${gateway.title}: дневная порция этой модели закончилась — подождите следующую раздачу или выберите другую модель`;
  if (/402|insufficient|credit|balance|quota|余额/i.test(t)) return `на счёте ${gateway.title} закончились средства`;
  if (/429|rate limit/i.test(t)) return `${gateway.title}: слишком много запросов — подождите немного`;
  return '';
}

export async function run({ text, model, sessionId, mcpUrl, web, signal, emit, gateway }) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const abort = new AbortController();
  const onAbort = () => abort.abort();
  signal.addEventListener('abort', onAbort);
  let stderrTail = '';
  const options = {
    mcpServers: { rikiddo: { type: 'http', url: mcpUrl } },
    strictMcpConfig: true,
    // через шлюз поиск в интернете (серверный инструмент Anthropic) не работает — остаётся чтение страниц
    tools: web ? (gateway ? ['WebFetch'] : WEB_TOOLS) : [],
    allowedTools: ['mcp__rikiddo__*', ...(web ? (gateway ? ['WebFetch'] : WEB_TOOLS) : [])],
    permissionMode: 'dontAsk',
    settingSources: [],
    systemPrompt: SYSTEM_PROMPT,
    includePartialMessages: true,
    maxTurns: 100,
    cwd: WORK_DIR,
    env: gateway ? gatewayEnv(gateway, model) : claudeEnv(),
    abortController: abort,
    stderr: (d) => {
      stderrTail = (stderrTail + d).slice(-1500);
    },
    ...(model ? { model } : {}),
    ...(sessionId ? { resume: sessionId } : {}),
  };

  let nextSession = sessionId;
  let usage;
  let sawText = false;
  let needBreak = false;
  try {
    for await (const msg of query({ prompt: text, options })) {
      if (msg.type === 'system' && msg.subtype === 'init') {
        nextSession = msg.session_id;
        const editorMcp = msg.mcp_servers?.find((s) => s.name === 'rikiddo');
        if (editorMcp && editorMcp.status !== 'connected' && editorMcp.status !== 'pending') emit({ ev: 'notice', text: `инструменты редактора не подключились (${editorMcp.status})` });
      } else if (msg.type === 'stream_event') {
        const e = msg.event;
        if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
          if (needBreak && sawText) emit({ ev: 'text', text: '\n\n' });
          needBreak = false;
          sawText = true;
          emit({ ev: 'text', text: e.delta.text });
        }
      } else if (msg.type === 'assistant') {
        for (const b of msg.message?.content ?? []) {
          if (b.type === 'tool_use') {
            needBreak = true;
            // вызовы инструментов редактора показывает сам редактор; здесь — только остальные (поиск)
            if (!b.name.startsWith('mcp__rikiddo__')) emit({ ev: 'tool', id: b.id, name: b.name, input: b.input });
          }
        }
      } else if (msg.type === 'user') {
        const content = msg.message?.content;
        if (Array.isArray(content)) {
          for (const b of content) if (b.type === 'tool_result') emit({ ev: 'tool_done', id: b.tool_use_id, error: Boolean(b.is_error) });
        }
      } else if (msg.type === 'result') {
        // цену Claude Code считает по тарифам Anthropic — для шлюзов она неверна, не показываем
        usage = { input: msg.usage?.input_tokens, output: msg.usage?.output_tokens, cost: gateway ? undefined : msg.total_cost_usd };
        if (msg.subtype !== 'success') {
          const reason = msg.subtype === 'error_max_turns' ? 'слишком длинная цепочка действий — напишите «продолжай»' : (msg.errors ?? []).join('; ') || msg.subtype;
          throw new Error(reason);
        }
        if (msg.is_error) throw new Error(String(msg.result || 'ошибка выполнения'));
      }
    }
  } catch (e) {
    if (signal.aborted) return { sessionId: nextSession, usage, aborted: true };
    if (gateway) {
      const plain = gatewayProblem(gateway, e.message);
      throw new Error(plain || `${gateway.title}: ${e.message}`);
    }
    const hint = /auth|login|credential|401|not logged/i.test(`${e.message} ${stderrTail}`) ? ' Похоже, нужно войти в аккаунт Claude заново.' : '';
    throw new Error(`${e.message}${hint}`);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return { sessionId: nextSession, usage };
}
