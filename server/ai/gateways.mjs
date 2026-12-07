// OpenRouter и AgentRouter: AI работает через встроенный Claude Code, направленный на шлюз по его ключу.
// Оба сервиса официально поддерживают Claude Code (AgentRouter других программ не пускает вовсе),
// поэтому инструменты редактора, история разговора и прерывание работают так же, как со входом в Claude.
import path from 'node:path';
import { DATA_DIR, patchSettings, readSettings } from '../paths.mjs';
import { claudeBinary, run as runClaude } from './claude.mjs';

const MODELS_TTL = 60 * 60 * 1000;

function makeGateway(spec) {
  const keyName = `${spec.id}ApiKey`;
  const modelName = `${spec.id}CustomModel`;
  const urlName = `${spec.id}BaseUrl`;
  let cache = { at: 0, models: null };

  const key = () => readSettings()[keyName] || process.env[spec.env] || '';
  const baseUrl = () => readSettings()[urlName] || spec.baseUrl;

  async function models() {
    let list = spec.models;
    if (spec.fetchModels) {
      if (!cache.models || Date.now() - cache.at > MODELS_TTL) {
        try {
          const fetched = await spec.fetchModels();
          if (fetched.length) cache = { at: Date.now(), models: fetched };
        } catch {
          /* нет сети — показываем запасной список */
        }
      }
      if (cache.models) list = cache.models;
    }
    const custom = String(readSettings()[modelName] || '').trim();
    return custom && !list.some((m) => m.id === custom) ? [{ id: custom, title: `${custom} (своя)` }, ...list] : list;
  }

  return {
    async status() {
      const k = key();
      return {
        id: spec.id,
        title: spec.title,
        hint: spec.hint,
        auth: 'key',
        keyUrl: spec.keyUrl,
        available: Boolean(claudeBinary()),
        loggedIn: Boolean(k),
        detail: !claudeBinary() ? 'не найден Claude Code — переустановите зависимости (npm install)' : k ? `ключ …${k.slice(-4)}` : 'ключ не задан',
        baseUrl: baseUrl(),
        defaultBaseUrl: spec.baseUrl,
        customModel: readSettings()[modelName] || '',
        models: await models(),
      };
    },

    /** Ключ, своя модель и адрес сервера. Пустая строка стирает значение. */
    login(payload = {}) {
      const patch = {};
      if (typeof payload.apiKey === 'string') patch[keyName] = payload.apiKey.trim() || undefined;
      if (typeof payload.customModel === 'string') patch[modelName] = payload.customModel.trim() || undefined;
      if (typeof payload.baseUrl === 'string') {
        const u = payload.baseUrl.trim().replace(/\/+$/, '');
        if (u && !/^https:\/\/[^\s/]+/i.test(u)) throw Object.assign(new Error('адрес сервера должен начинаться с https://'), { status: 400 });
        patch[urlName] = u || undefined;
      }
      patchSettings(patch);
    },

    async run(args) {
      const token = key();
      if (!token) throw new Error(`не задан ключ ${spec.title} — его можно ввести в настройках AI`);
      const list = await models();
      const model = args.model || list[0]?.id || '';
      return runClaude({
        ...args,
        model,
        gateway: { title: spec.title, baseUrl: baseUrl(), token, configDir: path.join(DATA_DIR, 'gateways', spec.id) },
      });
    },
  };
}

/** Модели OpenRouter: только те, что умеют вызывать инструменты; Claude — первыми (Claude Code рассчитан на них) */
async function openrouterModels() {
  const r = await fetch('https://openrouter.ai/api/v1/models?supported_parameters=tools', { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`OpenRouter ответил ${r.status}`);
  const all = ((await r.json()).data ?? []).filter((m) => m?.id && !/:(batch|tee|extended|beta)$/.test(m.id));
  all.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  const pick = (prefix, n) => all.filter((m) => m.id.startsWith(prefix)).slice(0, n);
  const price = (m) => {
    const p = Number(m.pricing?.prompt) * 1e6, c = Number(m.pricing?.completion) * 1e6;
    if (m.id.endsWith(':free') || (p === 0 && c === 0)) return 'бесплатно';
    return Number.isFinite(p) && Number.isFinite(c) ? `$${+p.toFixed(2)} / $${+c.toFixed(2)}` : '';
  };
  const chosen = [
    ...pick('anthropic/', 8),
    ...pick('openai/', 4),
    ...pick('google/', 4),
    ...pick('x-ai/', 2),
    ...pick('deepseek/', 2),
    ...pick('z-ai/', 2),
    ...pick('qwen/', 2),
    ...pick('moonshotai/', 2),
    ...all.filter((m) => m.id.endsWith(':free')).slice(0, 4),
  ];
  const seen = new Set();
  return chosen
    .filter((m) => !seen.has(m.id) && seen.add(m.id))
    .map((m) => ({ id: m.id, title: [m.name || m.id, price(m)].filter(Boolean).join(' · ') }));
}

export const openrouter = makeGateway({
  id: 'openrouter',
  title: 'OpenRouter',
  hint: 'Сотни моделей по одному ключу openrouter.ai — оплата по токенам',
  keyUrl: 'https://openrouter.ai/settings/keys',
  env: 'OPENROUTER_API_KEY',
  // Claude Code сам дописывает /v1/messages
  baseUrl: 'https://openrouter.ai/api',
  fetchModels: openrouterModels,
  models: [
    { id: 'anthropic/claude-fable-5.2', title: 'Claude Fable 5.2' },
    { id: 'anthropic/claude-haiku-5.5', title: 'Claude Haiku 5.5' },
  ],
});

export const agentrouter = makeGateway({
  id: 'agentrouter',
  title: 'AgentRouter',
  hint: 'Шлюз agentrouter.org: Claude, GPT, GLM и другие по одному ключу',
  keyUrl: 'https://agentrouter.org/console/token',
  env: 'AGENTROUTER_API_KEY',
  baseUrl: 'https://agentrouter.org',
  // список моделей у AgentRouter открыт только их «своим» программам, поэтому — известные модели и поле для своей
  models: [
    { id: 'claude-opus-4-8', title: 'Claude Opus 4.8' },
    { id: 'claude-opus-4-7', title: 'Claude Opus 4.7' },
    { id: 'claude-sonnet-4-5-20250929', title: 'Claude Sonnet 4.5' },
    { id: 'glm-5.2', title: 'GLM 5.2' },
    { id: 'glm-5.1', title: 'GLM 5.1' },
    { id: 'kimi-k2.6', title: 'Kimi K2.6' },
    { id: 'gpt-5.5', title: 'GPT-5.5' },
  ],
});
