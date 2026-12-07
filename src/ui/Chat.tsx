import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Check, Clapperboard, GitCompareArrows, Globe, KeyRound, LoaderCircle, LogIn, Palette, RefreshCw, RotateCcw, Settings2, Sparkles, Square, SquarePen, TriangleAlert, Zap } from 'lucide-react';
import { useStore } from '../state/store';
import { api } from '../api';
import { openProject, refreshProviders, saveSettings } from '../actions';
import { applyVariant, clearVariants } from '../features2';
import { newChat, revertTurn, sendChat, stopChat } from '../ai/client';
import { IconButton, Select, formatDuration } from './kit';
import { PopOutButton } from './Dock';
import { openSettings } from '../commands';
import type { ChatMessage, ProviderId, ProviderStatus } from '../types';
import { td, tx } from '../i18n';

/** Очень простой разбор разметки: абзацы, списки, **жирный**, `код` */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    out.push(tok.startsWith('**') ? <b key={m.index}>{tok.slice(2, -2)}</b> : <code key={m.index}>{tok.slice(1, -1)}</code>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Rich({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <>
      {blocks.map((block, i) => {
        const lines = block.split('\n');
        if (lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l))) {
          return (
            <ul key={i}>
              {lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''))}</li>)}
            </ul>
          );
        }
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <span key={j}>
                {inline(l.replace(/^#{1,4}\s+/, ''))}
                {j < lines.length - 1 && <br />}
              </span>
            ))}
          </p>
        );
      })}
    </>
  );
}

const kfmt = (n?: number) => (n === undefined ? '' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

function Message({ m, canRevert }: { m: ChatMessage; canRevert: boolean }) {
  if (m.role === 'user') {
    return (
      <div className="msg user">
        <div className="bubble">{m.parts.map((p, i) => (p.kind === 'text' ? <span key={i}>{p.text}</span> : null))}</div>
      </div>
    );
  }
  const last = m.parts[m.parts.length - 1];
  const thinking = m.pending && (!last || last.kind === 'error' || (last.kind === 'tool' && last.status !== 'run'));
  return (
    <div className="msg assistant">
      {m.parts.map((p, i) => {
        if (p.kind === 'text') return <div key={i} className="prose"><Rich text={p.text} /></div>;
        if (p.kind === 'error') return <div key={i} className="msg-error"><TriangleAlert size={14} /> {p.text}</div>;
        if (p.kind === 'projects') {
          return (
            <div key={i} className="made-projects">
              {p.items.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  className="made-project"
                  disabled={m.pending}
                  title={tx('Открыть этот проект. Остальные останутся в списке «Проекты»')}
                  onClick={() => void openProject(x.id).then(() => useStore.getState().toast(tx('Остальные ролики — в списке «Проекты»'), 'info')).catch((e) => useStore.getState().toast((e as Error).message, 'error'))}
                >
                  <Clapperboard size={14} />
                  <span>{x.name}</span>
                  <i>{formatDuration(x.duration)}</i>
                </button>
              ))}
            </div>
          );
        }
        return (
          <div key={i} className={`tool-chip ${p.status}`} title={p.detail || p.summary}>
            {p.status === 'run' ? <LoaderCircle size={13} className="spin" /> : p.status === 'ok' ? <Check size={13} /> : <TriangleAlert size={13} />}
            <span>{p.summary}</span>
          </div>
        );
      })}
      {thinking && <div className="typing" aria-label={tx('AI работает')}><i /><i /><i /></div>}
      {!m.pending && (Boolean(m.undoDepth) || m.usage) && (
        <div className="msg-foot">
          {Boolean(m.undoDepth) && (
            <button type="button" className="link-btn" disabled={!canRevert} onClick={() => revertTurn(m.id)} title={canRevert ? tx('Вернуть проект к состоянию до этого ответа') : tx('После этого ответа проект уже меняли — откатывайте через Ctrl+Z')}>
              <RotateCcw size={12} /> {tx('Откатить правки')}
            </button>
          )}
          {m.usage && (m.usage.input || m.usage.output) ? (
            <span className="usage" title={tx('Токены: запрос / ответ')}>
              ↑{kfmt(m.usage.input)}{m.usage.cached ? tx(' (из кэша {0})', kfmt(m.usage.cached)) : ''} ↓{kfmt(m.usage.output)}{m.usage.cost ? ` · $${m.usage.cost.toFixed(3)}` : ''}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}

const KEY_TEXT: Record<string, { title: string; about: string; placeholder: string }> = {
  'anthropic-api': {
    title: tx('Claude по API-ключу'),
    about: tx('Ключ создаётся в Claude Console. Оплата идёт по токенам, отдельно от подписки. Ключ хранится только на этом компьютере.'),
    placeholder: 'sk-ant-…',
  },
  openrouter: {
    title: tx('OpenRouter по ключу'),
    about: tx('Один ключ openrouter.ai — и доступны Claude, GPT, Gemini, Grok, DeepSeek и другие модели. Оплата по токенам на их сайте. Лучше всего с редактором работают модели Claude. Ключ хранится только на этом компьютере.'),
    placeholder: 'sk-or-…',
  },
  agentrouter: {
    title: tx('AgentRouter по ключу'),
    about: tx('Ключ создаётся в консоли agentrouter.org. AgentRouter пускает только Claude Code и подобные программы, поэтому AI работает через встроенный Claude Code. Список моделей берётся с их сайта. Учтите: AgentRouter предупреждает, что тем, кто пользуется им не для программирования, могут удвоить цены. Ключ хранится только на этом компьютере.'),
    placeholder: 'sk-…',
  },
};

export function LoginCard({ p }: { p: ProviderStatus }) {
  const [key, setKey] = useState('');
  const [waiting, setWaiting] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearInterval(timer.current), []);

  const login = async () => {
    try {
      await api('/api/ai/login', { body: { provider: p.id } });
      setWaiting(true);
      let tries = 0;
      clearInterval(timer.current);
      timer.current = window.setInterval(async () => {
        await refreshProviders();
        const now = useStore.getState().providers.find((x) => x.id === p.id);
        if (now?.loggedIn || ++tries > 60) {
          clearInterval(timer.current);
          setWaiting(false);
        }
      }, 3000);
    } catch (e) {
      useStore.getState().toast((e as Error).message, 'error');
    }
  };

  if (p.id === 'anthropic-api' || p.auth === 'key') {
    const text = KEY_TEXT[p.id] ?? KEY_TEXT['anthropic-api'];
    return (
      <form
        className="login-card"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('/api/ai/login', { body: { provider: p.id, apiKey: key } });
            setKey('');
            await refreshProviders();
          } catch (err) {
            useStore.getState().toast((err as Error).message, 'error');
          }
        }}
      >
        <KeyRound size={22} />
        <h3>{text.title}</h3>
        <p>{text.about}</p>
        {!p.available && <p className="dim">{td(p.detail)}</p>}
        <input className="text-input" type="password" autoComplete="off" placeholder={text.placeholder} value={key} onChange={(e) => setKey(e.target.value)} />
        <button type="submit" className="btn primary" disabled={!key.trim()}>{tx('Сохранить ключ')}</button>
        {p.keyUrl && (
          <button type="button" className="link-btn" onClick={() => void window.open(p.keyUrl, '_blank', 'noopener')}>
            <KeyRound size={12} /> {tx('Где взять ключ')}
          </button>
        )}
      </form>
    );
  }
  return (
    <div className="login-card">
      <LogIn size={22} />
      <h3>{p.id === 'claude' ? tx('Войдите в аккаунт Claude') : tx('Войдите в аккаунт ChatGPT')}</h3>
      {!p.available ? (
        <p>{td(p.detail)}</p>
      ) : (
        <>
          <p>
            {p.id === 'claude'
              ? tx('Откроется окно со входом через браузер. AI будет работать за счёт вашей подписки Claude — отдельный ключ не нужен.')
              : tx('Откроется окно со входом через браузер. AI будет работать за счёт вашей подписки ChatGPT (через Codex).')}
          </p>
          <button type="button" className="btn primary" onClick={() => void login()} disabled={waiting}>
            {waiting ? <><LoaderCircle size={15} className="spin" /> {tx('Жду входа…')}</> : <><LogIn size={15} /> {p.id === 'claude' ? tx('Войти через Claude') : tx('Войти через ChatGPT')}</>}
          </button>
          <button type="button" className="link-btn" onClick={() => void refreshProviders()}><RefreshCw size={12} /> {tx('Я уже вошёл — проверить')}</button>
        </>
      )}
    </div>
  );
}

/** Готовые сценарии: текст подставляется в поле ввода, его можно дописать и отправить */
const RECIPES: { title: string; hint: string; prompt: string }[] = [
  { title: tx('Нарезать на шортсы'), hint: tx('лучшие куски → вертикальные ролики с субтитрами'), prompt: tx('Нарежь этот ролик на шортсы: найди по расшифровке 3–5 самых цепляющих законченных кусков по 20–50 секунд и сделай из каждого вертикальный ролик с субтитрами.') },
  { title: tx('Ролик по сценарию'), hint: tx('озвучка, видеоряд и субтитры из текста'), prompt: tx('Сделай ролик по этому сценарию: озвучь, подбери видеоряд под каждую фразу и поставь субтитры.\n\nСценарий: ') },
  { title: tx('Вертикальный формат'), hint: tx('человек остаётся в кадре'), prompt: tx('Переведи ролик в вертикальный формат 9:16 так, чтобы человек оставался в кадре.') },
  { title: tx('Почистить речь'), hint: tx('паузы, слова-паразиты, шум'), prompt: tx('Почисти речь: вырежи паузы и слова-паразиты, убери шум из голоса и выровняй громкость.') },
  { title: tx('Перевод и дубляж'), hint: tx('субтитры и голос на другом языке'), prompt: tx('Переведи речь в ролике на английский: сделай переведённые субтитры и дубляж голосом.') },
  { title: tx('Варианты на выбор'), hint: tx('AI покажет несколько решений'), prompt: tx('Сделай три разных варианта начала ролика (первые 5 секунд), чтобы я выбрал лучший.') },
  { title: tx('Нарисовать картинку'), hint: tx('фон или вставка по описанию'), prompt: tx('Нарисуй картинку и поставь её на плейхед: ') },
  { title: tx('Запомнить мой стиль'), hint: tx('шрифты, цвета, темп — на будущее'), prompt: tx('Посмотри, как оформлен этот проект, и запомни это как мой стиль.') },
];

/** Варианты монтажа от AI: кнопки над полем ввода, по нажатию вариант встаёт на таймлайн */
function VariantBar({ busy }: { busy: boolean }) {
  const v = useStore((s) => s.variants);
  if (!v || !v.items.length) return null;
  return (
    <div className="variant-bar">
      <span className="variant-title"><GitCompareArrows size={13} /> {tx('Варианты — нажмите, чтобы посмотреть')}</span>
      <div className="variant-list">
        <button type="button" className={`chip${v.active === 'base' ? ' on' : ''}`} disabled={busy} onClick={() => applyVariant('base')}>{tx('Как было')}</button>
        {v.items.map((x) => (
          <button key={x.id} type="button" className={`chip${v.active === x.id ? ' on' : ''}`} disabled={busy} title={x.note} onClick={() => applyVariant(x.id)}>{x.name}</button>
        ))}
        <button type="button" className="link-btn" disabled={busy} title={tx('Оставить то, что сейчас на таймлайне, и убрать эти кнопки')} onClick={clearVariants}><Check size={12} /> {tx('Готово')}</button>
      </div>
    </div>
  );
}

const SUGGESTIONS = [
  tx('Вырежи все паузы из ролика'),
  tx('Добавь в начало анимированный заголовок «…»'),
  tx('Сделай ролик динамичнее: лёгкий наезд на каждом куске'),
  tx('Найди в интернете подходящий фон и поставь под текст'),
  tx('Нарежь ролик на шортсы с субтитрами'),
  tx('Сохрани выделенный элемент в библиотеку'),
];

export function Chat() {
  const chat = useStore((s) => s.chat);
  const busy = useStore((s) => s.aiBusy);
  const providers = useStore((s) => s.providers);
  const provider = useStore((s) => s.provider);
  const model = useStore((s) => s.model);
  const web = useStore((s) => s.webAccess);
  const selCount = useStore((s) => s.selection.length);
  const pastLen = useStore((s) => s.past.length);
  const [text, setText] = useState('');
  const [recipes, setRecipes] = useState(false);
  const recipesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!recipes) return;
    const doc = recipesRef.current?.ownerDocument ?? document;
    const onDown = (e: PointerEvent) => {
      if (!recipesRef.current?.contains(e.target as Node)) setRecipes(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setRecipes(false);
    doc.addEventListener('pointerdown', onDown);
    doc.addEventListener('keydown', onKey);
    return () => {
      doc.removeEventListener('pointerdown', onDown);
      doc.removeEventListener('keydown', onKey);
    };
  }, [recipes]);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const current = providers.find((p) => p.id === provider);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, el.scrollHeight)}px`;
  }, [text]);

  const send = () => {
    if (!text.trim() || busy || !current?.loggedIn) return;
    void sendChat(text);
    setText('');
  };

  const pickProvider = (id: ProviderId) => {
    const next = providers.find((p) => p.id === id);
    const nextModel = next?.models[0]?.id ?? '';
    useStore.setState({ provider: id, model: nextModel });
    saveSettings({ provider: id, model: nextModel });
    if (chat.length) void newChat();
  };

  const lastAssistant = [...chat].reverse().find((m) => m.role === 'assistant');

  return (
    <aside className="chat">
      <header className="chat-head">
        <span className="chat-title"><Sparkles size={16} /> AI</span>
        <IconButton title={web ? tx('Доступ в интернет включён: AI может искать и скачивать исходники') : tx('Доступ в интернет выключен')} active={web} onClick={() => { useStore.setState({ webAccess: !web }); saveSettings({ webAccess: !web }); }}>
          <Globe size={16} />
        </IconButton>
        <IconButton title={tx('Мой стиль: что AI помнит о вашем вкусе')} onClick={() => useStore.setState({ dialog: 'style' })}><Palette size={16} /></IconButton>
        <IconButton title={tx('Новый разговор')} onClick={() => void newChat()} disabled={busy}><SquarePen size={16} /></IconButton>
        <IconButton title={tx('Настройки AI')} onClick={() => openSettings('ai')}><Settings2 size={16} /></IconButton>
        <PopOutButton id="chat" />
      </header>
      <div className="chat-config">
        <Select
          title={tx('Чьим аккаунтом пользоваться')}
          value={provider}
          options={providers.length ? providers.map((p) => ({ value: p.id, label: `${td(p.title)}${p.loggedIn ? '' : tx(' — нет входа')}` })) : [{ value: provider, label: tx('Загрузка…') }]}
          onChange={pickProvider}
        />
        {current && current.models.length > 1 && (
          <Select title={tx('Модель')} value={model} options={current.models.map((m) => ({ value: m.id, label: td(m.title) }))} onChange={(v) => { useStore.setState({ model: v }); saveSettings({ model: v }); }} />
        )}
      </div>

      <div className="chat-list" ref={listRef}>
        {current && !current.loggedIn ? (
          <LoginCard p={current} />
        ) : chat.length === 0 ? (
          <div className="chat-empty">
            <h3>{tx('Что монтируем?')}</h3>
            <p>{tx('Опишите результат обычными словами. AI сам режет, расставляет клипы, пишет титры и анимации, а готовые вещи сохраняет в библиотеку, чтобы не делать их заново.')}</p>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" onClick={() => { setText(s); inputRef.current?.focus(); }}>{s}</button>
              ))}
            </div>
          </div>
        ) : (
          chat.map((m) => <Message key={m.id} m={m} canRevert={m === lastAssistant && m.pastLen === pastLen} />)
        )}
      </div>

      <div className="composer" ref={recipesRef}>
        <VariantBar busy={busy} />
        {!busy && (lastAssistant?.usage?.input ?? 0) > 60000 && (
          <div className="cost-hint">
            <span>{tx('Разговор стал длинным: каждый новый запрос заново оплачивает всю историю.')}</span>
            <button type="button" className="link-btn" onClick={() => void newChat()}>{tx('Начать новый')}</button>
          </div>
        )}
        {selCount > 0 && <div className="context-chip">{tx('AI видит выделение:')} {selCount} {selCount === 1 ? tx('клип') : selCount < 5 ? tx('клипа') : tx('клипов')}</div>}
        {recipes && (
          <div className="menu up" role="menu">
            {RECIPES.map((r) => (
              <button
                key={r.title}
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  setRecipes(false);
                  setText(r.prompt);
                  inputRef.current?.focus();
                }}
              >
                <Zap size={15} />
                <span>
                  <b>{r.title}</b>
                  <small>{r.hint}</small>
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="composer-box">
          <button type="button" className={`recipes-btn${recipes ? ' on' : ''}`} title={tx('Готовые сценарии: шортсы, ролик по тексту, перевод…')} aria-label={tx('Готовые сценарии')} aria-haspopup="menu" aria-expanded={recipes} disabled={!current?.loggedIn} onClick={() => setRecipes(!recipes)}><Zap size={15} /></button>
          <textarea
            ref={inputRef}
            rows={1}
            value={text}
            placeholder={current?.loggedIn ? tx('Напишите, что сделать…') : tx('Сначала войдите в аккаунт')}
            disabled={!current?.loggedIn}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          {busy ? (
            <button type="button" className="send stop" onClick={stopChat} title={tx('Остановить')} aria-label={tx('Остановить')}><Square size={14} /></button>
          ) : (
            <button type="button" className="send" onClick={send} disabled={!text.trim() || !current?.loggedIn} title={tx('Отправить (Enter)')} aria-label={tx('Отправить')}><ArrowUp size={17} /></button>
          )}
        </div>
      </div>
    </aside>
  );
}
