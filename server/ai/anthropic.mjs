// Claude по API-ключу (Claude API): цикл «модель → инструменты редактора → модель» крутится здесь,
// локально. Это официальный путь для случая, когда приложением пользуются другие люди.
import Anthropic from '@anthropic-ai/sdk';
import { patchSettings, readSettings } from '../paths.mjs';
import { SYSTEM_PROMPT } from './prompt.mjs';
import { TOOLS } from './tools.mjs';

const MODELS = [
  { id: 'claude-opus-5-5', title: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', title: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', title: 'Claude Haiku 5.5' },
  { id: 'claude-fable-5-2', title: 'Claude Fable 5.2' },
];
const DEFAULT_MODEL = 'claude-opus-5-5';
// у этих моделей есть серверный запасной вариант на случай отказа классификатора
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2']);
const MAX_STEPS = 60;

const conversations = new Map();
let convSeq = 1;

function apiKey() {
  return readSettings().anthropicApiKey || process.env.ANTHROPIC_API_KEY || '';
}

export async function status() {
  const key = apiKey();
  return {
    id: 'anthropic-api',
    title: 'Claude API',
    hint: 'По API-ключу из Claude Console — оплата по токенам',
    auth: 'key',
    available: true,
    loggedIn: Boolean(key),
    detail: key ? `ключ …${key.slice(-4)}` : 'ключ не задан',
    models: MODELS,
  };
}

export function login(payload) {
  const key = String(payload?.apiKey ?? '').trim();
  patchSettings({ anthropicApiKey: key || undefined });
}

/** Минимальная проверка входа инструмента по его схеме: при потоковой передаче сервер вход не проверяет */
function validate(schema, value, at = 'input') {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return `${at}: нужен объект`;
    for (const key of schema.required ?? []) if (value[key] === undefined) return `${at}: нет обязательного поля "${key}"`;
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (value[key] === undefined) continue;
      const err = validate(sub, value[key], `${at}.${key}`);
      if (err) return err;
    }
    return null;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return `${at}: нужен массив`;
    for (let i = 0; i < value.length; i++) {
      const err = validate(schema.items, value[i], `${at}[${i}]`);
      if (err) return err;
    }
    return null;
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') return `${at}: нужна строка`;
    if (schema.enum && !schema.enum.includes(value)) return `${at}: допустимо ${schema.enum.join(', ')}`;
    return null;
  }
  if (schema.type === 'number') return typeof value === 'number' && Number.isFinite(value) ? null : `${at}: нужно число`;
  return null;
}

function toToolResultContent(content) {
  return content.map((c) =>
    c.type === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: c.mimeType || 'image/jpeg', data: c.data } }
      : { type: 'text', text: String(c.text ?? '') },
  );
}

function webTools(model) {
  const modern = model !== 'claude-haiku-5-5';
  return [
    { type: modern ? 'web_search_20260209' : 'web_search_20250305', name: 'web_search', max_uses: 8 },
    { type: modern ? 'web_fetch_20260209' : 'web_fetch_20250910', name: 'web_fetch', max_uses: 8 },
  ];
}

export async function run({ text, model, sessionId, web, signal, emit, callTool }) {
  const key = apiKey();
  if (!key) throw new Error('не задан API-ключ Claude');
  const client = new Anthropic({ apiKey: key });
  const modelId = MODELS.some((m) => m.id === model) ? model : DEFAULT_MODEL;

  let conv = sessionId ? conversations.get(sessionId) : null;
  if (!conv) {
    sessionId = `api_${convSeq++}`;
    conv = { messages: [] };
    conversations.set(sessionId, conv);
  }
  const messages = conv.messages;
  const checkpoint = messages.length;
  messages.push({ role: 'user', content: text });

  const tools = [
    ...TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema, eager_input_streaming: true })),
    ...(web ? webTools(modelId) : []),
  ];
  const usage = { input: 0, output: 0 };
  let jsonRetries = 0;
  let sawText = false;
  let needBreak = false;

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const params = {
        model: modelId,
        max_tokens: 64000,
        system: SYSTEM_PROMPT,
        cache_control: { type: 'ephemeral' },
        tools,
        messages,
        ...(modelId === 'claude-opus-5-5' ? { output_config: { effort: 'medium' } } : {}),
      };
      const stream = FALLBACK_MODELS.has(modelId)
        ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
        : client.messages.stream(params, { signal });
      stream.on('text', (delta) => {
        if (needBreak && sawText) emit({ ev: 'text', text: '\n\n' });
        needBreak = false;
        sawText = true;
        emit({ ev: 'text', text: delta });
      });

      let message;
      try {
        message = await stream.finalMessage();
        jsonRetries = 0;
      } catch (err) {
        if (signal.aborted) throw err;
        // непарсящийся вход инструмента или обрыв соединения — переспрашиваем ход; ошибки API отдаём наверх
        if (err instanceof Anthropic.APIError || jsonRetries++ >= 2) throw err;
        continue;
      }
      usage.input += (message.usage?.input_tokens ?? 0) + (message.usage?.cache_read_input_tokens ?? 0) + (message.usage?.cache_creation_input_tokens ?? 0);
      usage.output += message.usage?.output_tokens ?? 0;

      for (const b of message.content) {
        if (b.type === 'server_tool_use') {
          emit({ ev: 'tool', id: b.id, name: b.name === 'web_fetch' ? 'WebFetch' : 'WebSearch', input: b.input });
          emit({ ev: 'tool_done', id: b.id, error: false });
          needBreak = true;
        }
      }

      if (message.stop_reason === 'refusal') {
        messages.push({ role: 'assistant', content: message.content });
        throw new Error('модель отказалась выполнять этот запрос');
      }
      if (message.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content: message.content });
        continue;
      }
      const toolUses = message.content.filter((b) => b.type === 'tool_use');
      if (message.stop_reason === 'max_tokens' && toolUses.length) throw new Error('ответ модели оборвался на вызове инструмента — попросите сделать задачу частями');
      messages.push({ role: 'assistant', content: message.content });
      if (!toolUses.length) break;

      needBreak = true;
      // инструменты одного хода выполняем разом, результаты возвращаем одним сообщением
      const results = await Promise.all(
        toolUses.map(async (tu) => {
          const def = TOOLS.find((t) => t.name === tu.name);
          const problem = def ? validate(def.input_schema, tu.input) : `нет инструмента ${tu.name}`;
          if (problem) return { type: 'tool_result', tool_use_id: tu.id, is_error: true, content: `INVALID_JSON: ${problem}` };
          const out = await callTool(tu.name, tu.input);
          return { type: 'tool_result', tool_use_id: tu.id, is_error: out.isError || undefined, content: toToolResultContent(out.content) };
        }),
      );
      messages.push({ role: 'user', content: results });
      if (signal.aborted) break;
    }
  } catch (err) {
    if (signal.aborted) {
      // оборванный ход убираем из истории, чтобы следующий запрос начался с целого состояния
      messages.length = checkpoint;
      return { sessionId, usage, aborted: true };
    }
    if (err instanceof Anthropic.AuthenticationError) throw new Error('API-ключ не подошёл — проверьте его в настройках ИИ');
    if (err instanceof Anthropic.RateLimitError) throw new Error('превышен лимит запросов Claude API — подождите немного');
    if (err instanceof Anthropic.APIError) {
      messages.length = checkpoint;
      throw new Error(`Claude API (${err.status ?? 'сеть'}): ${err.message}`);
    }
    throw err;
  }
  return { sessionId, usage };
}
