// OpenRouter и AgentRouter: AI работает через встроенный Claude Code, направленный на шлюз по его ключу.
// Оба сервиса официально поддерживают Claude Code (AgentRouter других программ не пускает вовсе),
// поэтому инструменты редактора, история разговора и прерывание работают так же, как со входом в Claude.
import path from 'node:path';
import { DATA_DIR, patchSettings, readSettings } from '../paths.mjs';
import { claudeBinary, run as runClaude } from './claude.mjs';
import { hasCodex, run as runCodex } from './codex.mjs';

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
          const fetched = await spec.fetchModels(baseUrl());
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

  /** Через что пойдёт модель: Claude Code и Codex ведут разные журналы, разговор между ними не переносится */
  const routeOf = (model) => (cache.models ?? spec.models).find((m) => m.id === model)?.route ?? 'claude';

  return {
    sessionKey: (model) => routeOf(model),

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
      // модели только с форматом OpenAI идут через Codex, остальные — через Claude Code
      const viaCodex = list.find((m) => m.id === model)?.route === 'codex';
      const gateway = { title: spec.title, baseUrl: baseUrl(), token, configDir: path.join(DATA_DIR, 'gateways', viaCodex ? `${spec.id}-codex` : spec.id) };
      if (viaCodex && !hasCodex()) throw new Error('для этой модели нужен Codex CLI: npm install -g @openai/codex');
      return viaCodex ? runCodex({ ...args, model, gateway }) : runClaude({ ...args, model, gateway });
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

/**
 * Модели AgentRouter — с их открытой страницы цен (/api/pricing). Через Claude Code работают только модели
 * с форматом Anthropic; остальные (например, только OpenAI-формат) в список не попадают.
 */
async function agentrouterModels(base) {
  const r = await fetch(`${new URL(base).origin}/api/pricing`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`AgentRouter ответил ${r.status}`);
  const j = await r.json();
  // модели, закрытые для обычной группы ключей (например, только для svip), не показываем — они всё равно не ответят
  const groups = new Set(Object.keys(j.usable_group ?? { default: 1 }));
  const codex = hasCodex();
  const list = [];
  for (const m of j.data ?? []) {
    if (!m?.model_name) continue;
    if (Array.isArray(m.enable_groups) && !m.enable_groups.some((g) => groups.has(g))) continue;
    const types = m.supported_endpoint_types ?? [];
    if (types.includes('anthropic')) list.push({ id: m.model_name, title: m.model_name, route: 'claude' });
    else if (codex && types.some((t) => /^openai/.test(t))) list.push({ id: m.model_name, title: `${m.model_name} (через Codex)`, route: 'codex' });
  }
  const rank = (m) => (/claude/i.test(m.id) ? 0 : m.route === 'claude' ? 1 : 2);
  list.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  return list;
}

export const agentrouter = makeGateway({
  id: 'agentrouter',
  title: 'AgentRouter',
  hint: 'Шлюз agentrouter.org: Claude, GPT, GLM и другие по одному ключу',
  keyUrl: 'https://agentrouter.org/console/token',
  env: 'AGENTROUTER_API_KEY',
  baseUrl: 'https://agentrouter.org',
  fetchModels: agentrouterModels,
  // запасной список, если страница цен недоступна; набор моделей у AgentRouter часто меняется
  models: [
    { id: 'deepseek-v4.1-flash', title: 'deepseek-v4.1-flash' },
    { id: 'claude-opus-5-5', title: 'claude-opus-5-5' },
  ],
});
