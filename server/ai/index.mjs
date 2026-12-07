// Диспетчер ИИ: один разговор, выбранный провайдер, передача вызовов инструментов в редактор.
import crypto from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { TOOLS } from './tools.mjs';
import { buildUserMessage } from './prompt.mjs';
import { readStyle } from '../paths.mjs';
import { readGuide } from './knowledge.mjs';
import * as claude from './claude.mjs';
import * as codex from './codex.mjs';
import * as anthropicApi from './anthropic.mjs';
import { agentrouter, openrouter } from './gateways.mjs';

export const MCP_SECRET = crypto.randomBytes(18).toString('hex');

const PROVIDERS = { claude, codex, 'anthropic-api': anthropicApi, openrouter, agentrouter };
const TOOL_TIMEOUT = 5 * 60 * 1000;

let editor = null;
const pending = new Map();
const conv = { provider: null, sessionId: null, abort: null, sent: null, key: null };

export function setEditor(socket) {
  editor = socket;
}
export function clearEditor(socket) {
  if (editor !== socket) return;
  editor = null;
  for (const p of pending.values()) p.resolve({ isError: true, content: [{ type: 'text', text: 'редактор отключился' }] });
  pending.clear();
}

function emit(event) {
  if (editor?.readyState === 1) editor.send(JSON.stringify({ type: 'ai', ...event }));
}

export function onEditorMessage(msg) {
  if (msg.type !== 'tool_result') return;
  const p = pending.get(msg.callId);
  if (!p) return;
  pending.delete(msg.callId);
  clearTimeout(p.timer);
  p.resolve({ content: Array.isArray(msg.content) ? msg.content : [{ type: 'text', text: String(msg.content ?? '') }], isError: Boolean(msg.isError) });
}

/** Выполнить инструмент редактора: вызов уходит в интерфейс, ответ возвращается сюда */
export function callTool(name, args) {
  if (!TOOLS.some((t) => t.name === name)) return Promise.resolve({ isError: true, content: [{ type: 'text', text: `нет инструмента ${name}` }] });
  if (name === 'guide') {
    // справочник читается на сервере: редактору остаётся только показать, что AI его открыл
    const id = `g_${crypto.randomBytes(4).toString('hex')}`;
    emit({ ev: 'tool', id, name: 'guide', input: { query: String(args?.topic ?? '') } });
    const out = readGuide(args?.topic);
    emit({ ev: 'tool_done', id, error: Boolean(out.isError) });
    return Promise.resolve(out);
  }
  if (!editor || editor.readyState !== 1) return Promise.resolve({ isError: true, content: [{ type: 'text', text: 'окно редактора закрыто — инструмент выполнить негде' }] });
  const callId = crypto.randomBytes(8).toString('hex');
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(callId);
      resolve({ isError: true, content: [{ type: 'text', text: 'редактор не ответил за 5 минут' }] });
    }, TOOL_TIMEOUT);
    pending.set(callId, { resolve, timer });
    editor.send(JSON.stringify({ type: 'tool', callId, name, args: args ?? {} }));
  });
}

// ---------- MCP: по этой точке к инструментам подключаются Claude Code и Codex ----------

function buildMcpServer() {
  const server = new Server({ name: 'rikiddo', version: '0.2.1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const out = await callTool(req.params.name, req.params.arguments);
    return { content: out.content, isError: out.isError };
  });
  return server;
}

export async function handleMcp(req, res, body) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null }));
    return;
  }
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

// ---------- провайдеры ----------

export async function providers() {
  const list = await Promise.all(
    Object.values(PROVIDERS).map((p) =>
      p.status().catch((e) => ({ id: 'unknown', title: '?', hint: '', available: false, loggedIn: false, models: [], detail: e.message })),
    ),
  );
  return list;
}

export function login(provider, payload) {
  const p = PROVIDERS[provider];
  if (!p) throw Object.assign(new Error('неизвестный провайдер'), { status: 400 });
  return p.login(payload);
}

export function reset() {
  conv.abort?.abort();
  conv.sessionId = null;
  conv.provider = null;
  conv.sent = null;
  conv.key = null;
}

export function stop() {
  conv.abort?.abort();
}

export function isBusy() {
  return Boolean(conv.abort);
}

export function chat({ provider, model, text, context, web, port }) {
  const p = PROVIDERS[provider];
  if (!p) throw Object.assign(new Error('неизвестный провайдер'), { status: 400 });
  if (conv.abort) throw Object.assign(new Error('ИИ ещё выполняет предыдущий запрос'), { status: 409 });
  // у шлюзов модели могут идти разными путями (Claude Code или Codex) — при смене пути разговор начинается заново
  const key = p.sessionKey?.(model) ?? null;
  if (conv.provider !== provider || conv.key !== key) {
    conv.provider = provider;
    conv.key = key;
    conv.sessionId = null;
    conv.sent = null;
  }
  const abort = new AbortController();
  conv.abort = abort;
  const mcpUrl = `http://127.0.0.1:${port}/mcp/${MCP_SECRET}`;
  emit({ ev: 'start' });
  // экономия токенов: то, что AI уже получил в этом разговоре и что не менялось, повторно не отправляем
  const now = { project: JSON.stringify(context?.project ?? null), library: JSON.stringify(context?.library ?? null), style: readStyle() };
  const before = conv.sessionId ? conv.sent : null;
  const lean = context ? { ...context, project: before?.project === now.project ? undefined : context.project, library: before?.library === now.library ? undefined : context.library } : context;
  conv.sent = now;
  p.run({ text: buildUserMessage(text, lean, before?.style === now.style ? '' : now.style), model, sessionId: conv.sessionId, mcpUrl, web, signal: abort.signal, emit, callTool })
    .then((r) => {
      if (r.sessionId) conv.sessionId = r.sessionId;
      emit({ ev: 'done', usage: r.usage, aborted: Boolean(r.aborted) });
    })
    .catch((e) => {
      emit({ ev: 'error', text: e?.message || String(e) });
    })
    .finally(() => {
      if (conv.abort === abort) conv.abort = null;
    });
}
