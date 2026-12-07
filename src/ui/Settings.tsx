// Окно настроек: разделы слева, поиск по всем настройкам, изменения применяются сразу (как в Windows и VS Code).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Check, Download, FolderOpen, Info, KeyRound, Keyboard, Mic, MonitorPlay, Palette, RotateCcw, Search, SlidersHorizontal, Sparkles, X,
} from 'lucide-react';
import { version } from '../../package.json';
import { getState, useStore } from '../state/store';
import { api } from '../api';
import { flushSave, refreshProviders, saveSettings } from '../actions';
import { newChat } from '../ai/client';
import { ACCENTS, resetPrefs, setPref, setSkim, setSnap, usePrefs, type AccentId, type ExportQuality, type Overlay } from '../prefs';
import { REPO_URL, SHORTCUT_GROUPS, openRepo, revealDataDir } from '../commands';
import { LoginCard } from './Chat';
import { Select, Toggle } from './kit';
import { LANGS, lang, setLang, td, tx, type Lang } from '../i18n';
import type { ProviderId, ProviderStatus } from '../types';

// ---------- данные с сервера ----------

interface ServerSettings {
  hasOpenaiKey?: boolean; hasElevenlabsKey?: boolean; hasPexelsKey?: boolean; hasPixabayKey?: boolean;
  freeImages?: boolean; sttLanguage?: string; sttQuality?: string; ttsVoice?: string;
}

/** Маленький кэш запросов окна настроек: один запрос на адрес, пока окно открыто */
const cache = new Map<string, Promise<unknown>>();
function useRemote<T>(url: string, rev = 0): T | null {
  const [data, setData] = useState<T | null>(null);
  useEffect(() => {
    const key = `${url}#${rev}`;
    if (!cache.has(key)) cache.set(key, api<T>(url).catch(() => null));
    let alive = true;
    void (cache.get(key) as Promise<T | null>).then((d) => alive && setData(d));
    return () => void (alive = false);
  }, [url, rev]);
  return data;
}

// серверные настройки меняются из окна — после записи перечитываем
const serverRev = { n: 0, listeners: new Set<() => void>() };
function bumpServer() {
  serverRev.n++;
  for (const l of serverRev.listeners) l();
}
function useServerSettings() {
  const [rev, setRev] = useState(serverRev.n);
  useEffect(() => {
    const on = () => setRev(serverRev.n);
    serverRev.listeners.add(on);
    return () => void serverRev.listeners.delete(on);
  }, []);
  return useRemote<ServerSettings>('/api/settings', rev);
}
async function writeServer(patch: Record<string, unknown>) {
  await api('/api/settings', { body: patch });
  bumpServer();
}

// ---------- элементы ----------

function Row(props: { label: string; hint?: ReactNode; children?: ReactNode; wide?: boolean }) {
  return (
    <div className={`set-row${props.wide ? ' wide' : ''}`}>
      <div className="set-text">
        <b>{props.label}</b>
        {props.hint && <small>{props.hint}</small>}
      </div>
      {props.children && <div className="set-control">{props.children}</div>}
    </div>
  );
}

function KeyField(props: { label: string; hint: string; name: string; has?: boolean; placeholder: string }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (v: string) => {
    setBusy(true);
    try {
      await writeServer({ [props.name]: v });
      setValue('');
      getState().toast(v ? tx('Ключ сохранён') : tx('Ключ удалён'), 'ok');
    } catch (e) {
      getState().toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row label={props.label} hint={props.hint} wide>
      <div className="key-field">
        <span className={`key-state${props.has ? ' on' : ''}`}>{props.has ? <><Check size={12} /> {tx('задан')}</> : tx('не задан')}</span>
        <input
          className="text-input"
          type="password"
          autoComplete="off"
          placeholder={props.has ? tx('Новый ключ — заменит старый') : props.placeholder}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && value.trim() && void save(value.trim())}
        />
        <button type="button" className="btn" disabled={busy || !value.trim()} onClick={() => void save(value.trim())}>{tx('Сохранить')}</button>
        {props.has && <button type="button" className="btn ghost" disabled={busy} onClick={() => void save('')}>{tx('Удалить')}</button>}
      </div>
    </Row>
  );
}

// ---------- разделы ----------

function LanguageRow() {
  return (
    <Row label={tx('Язык интерфейса')} hint={tx('Интерфейс перезапустится на выбранном языке. AI тоже будет отвечать на нём.')}>
      <Select
        value={lang}
        options={LANGS.map((l) => ({ value: l.id, label: l.title }))}
        onChange={(v) => {
          if (v === lang) return;
          saveSettings({ lang: v });
          // после перезагрузки снова откроем настройки — там, где человек был
          sessionStorage.setItem('rikiddo.reopen', 'general');
          void flushSave().finally(() => setLang(v as Lang));
        }}
      />
    </Row>
  );
}

function StartupRow() {
  const startup = usePrefs((p) => p.startup);
  return (
    <Row label={tx('При запуске')} hint={tx('Что показать, когда программа открывается.')}>
      <Select value={startup} options={[{ value: 'last', label: tx('Открыть последний проект') }, { value: 'projects', label: tx('Показать список проектов') }]} onChange={(v) => setPref('startup', v as 'last' | 'projects')} />
    </Row>
  );
}

function DataRow() {
  const dir = useStore((s) => s.dataDir);
  return (
    <Row label={tx('Папка с данными')} hint={<span className="mono-path">{dir || tx('проекты, медиа, библиотека и скачанные модели')}</span>}>
      <button type="button" className="btn" onClick={revealDataDir}><FolderOpen size={14} /> {tx('Открыть')}</button>
    </Row>
  );
}

function AccentRow() {
  const accent = usePrefs((p) => p.accent);
  return (
    <Row label={tx('Акцентный цвет')} hint={tx('Интерфейс серый, а цвет моря — только у кнопок, выделения и плейхеда.')} wide>
      <div className="swatches" role="radiogroup" aria-label={tx('Акцентный цвет')}>
        {(Object.keys(ACCENTS) as AccentId[]).map((id) => (
          <button key={id} type="button" role="radio" aria-checked={accent === id} className={`swatch${accent === id ? ' on' : ''}`} onClick={() => setPref('accent', id)}>
            <i style={{ background: `linear-gradient(135deg, ${ACCENTS[id].accent}, ${ACCENTS[id].accent2})` }} />
            {tx(ACCENTS[id].title)}
          </button>
        ))}
      </div>
    </Row>
  );
}

function ScaleRow() {
  const scale = usePrefs((p) => p.uiScale);
  return (
    <Row label={tx('Масштаб интерфейса')} hint={tx('Размер всех надписей и кнопок — для больших и маленьких экранов.')}>
      <Select value={scale} options={[0.8, 0.9, 1, 1.1, 1.25, 1.5].map((v) => ({ value: v, label: `${Math.round(v * 100)}%` }))} onChange={(v) => setPref('uiScale', v)} />
    </Row>
  );
}

function PreviewRows() {
  const q = usePrefs((p) => p.previewQuality);
  const overlay = usePrefs((p) => p.overlay);
  return (
    <>
      <Row label={tx('Качество превью')} hint={tx('Экономное рисует кадр в половинном разрешении — быстрее на слабых компьютерах. На экспорт не влияет.')}>
        <Select value={q} options={[{ value: 'full', label: tx('Полное') }, { value: 'half', label: tx('Экономное (½)') }]} onChange={(v) => setPref('previewQuality', v as 'full' | 'half')} />
      </Row>
      <Row label={tx('Разметка кадра')} hint={tx('Что рисовать поверх превью. Переключается и кнопкой с сеткой под кадром.')}>
        <Select<Overlay> value={overlay} options={[{ value: 'off', label: tx('Без разметки') }, { value: 'safe', label: tx('Безопасные зоны') }, { value: 'grid', label: tx('Сетка третей') }]} onChange={(v) => setPref('overlay', v)} />
      </Row>
    </>
  );
}

function TimelineRows() {
  const snap = useStore((s) => s.snap);
  const skim = useStore((s) => s.skim);
  return (
    <>
      <Row label={tx('Прилипание')} hint={tx('Клипы примагничиваются к краям других клипов, меткам и плейхеду.')}><Toggle value={snap} onChange={setSnap} /></Row>
      <Row label={tx('Просмотр по наведению')} hint={tx('Превью показывает кадр под указателем мыши, не сдвигая плейхед.')}><Toggle value={skim} onChange={setSkim} /></Row>
    </>
  );
}

function AiRows() {
  const providers = useStore((s) => s.providers);
  const provider = useStore((s) => s.provider);
  const model = useStore((s) => s.model);
  const web = useStore((s) => s.webAccess);
  const current = providers.find((p) => p.id === provider);
  useEffect(() => void refreshProviders(true), []);
  return (
    <>
      <Row label={tx('Подключение AI')} hint={current ? (current.loggedIn ? `${td(current.hint)} · ${tx('подключено')}` : tx('Нужно войти или ввести ключ — ниже')) : tx('Загрузка…')}>
        <Select<ProviderId>
          value={provider}
          options={providers.length ? providers.map((p) => ({ value: p.id, label: `${td(p.title)}${p.loggedIn ? '' : tx(' — нет входа')}` })) : [{ value: provider, label: tx('Загрузка…') }]}
          onChange={(id) => {
            const next = providers.find((p) => p.id === id);
            const nextModel = next?.models[0]?.id ?? '';
            useStore.setState({ provider: id, model: nextModel });
            saveSettings({ provider: id, model: nextModel });
            if (getState().chat.length) void newChat();
          }}
        />
      </Row>
      {current && !current.loggedIn && (
        <div className="set-login"><LoginCard p={current} /></div>
      )}
      {current && current.loggedIn && (current.auth === 'key' || current.id === 'anthropic-api') && <KeyRows p={current} />}
      {current && current.models.length > 1 && (
        <Row label={tx('Модель')} hint={tx('Более сильная модель лучше монтирует, но расходует больше лимита подписки.')}>
          <Select value={model} options={current.models.map((m) => ({ value: m.id, label: td(m.title) }))} onChange={(v) => { useStore.setState({ model: v }); saveSettings({ model: v }); }} />
        </Row>
      )}
      <Row label={tx('Доступ в интернет')} hint={tx('AI может искать и скачивать исходники: фоны, музыку, картинки.')}>
        <Toggle value={web} onChange={(v) => { useStore.setState({ webAccess: v }); saveSettings({ webAccess: v }); }} />
      </Row>
      <Row label={tx('Мой стиль')} hint={tx('Заметки о вашем вкусе, которые AI учитывает во всех проектах.')}>
        <button type="button" className="btn" onClick={() => useStore.setState({ dialog: 'style' })}>{tx('Открыть…')}</button>
      </Row>
    </>
  );
}

/** Для сервисов с входом по ключу: удалить ключ, задать свою модель и адрес сервера */
function KeyRows({ p }: { p: ProviderStatus }) {
  const [model, setModel] = useState(p.customModel ?? '');
  const [url, setUrl] = useState(p.baseUrl ?? '');
  useEffect(() => setModel(p.customModel ?? ''), [p.customModel]);
  useEffect(() => setUrl(p.baseUrl ?? ''), [p.baseUrl]);
  const send = async (body: Record<string, unknown>, done: string) => {
    try {
      await api('/api/ai/login', { body: { provider: p.id, ...body } });
      await refreshProviders(true);
      getState().toast(done, 'ok');
    } catch (e) {
      getState().toast((e as Error).message, 'error');
    }
  };
  return (
    <>
      <Row label={tx('Ключ {0}', td(p.title))} hint={td(p.detail)}>
        <button
          type="button"
          className="btn ghost"
          onClick={() => window.confirm(tx('Удалить ключ {0} с этого компьютера?', td(p.title))) && void send({ apiKey: '' }, tx('Ключ удалён'))}
        >
          {tx('Удалить ключ')}
        </button>
      </Row>
      {p.defaultBaseUrl !== undefined && (
        <>
          <Row label={tx('Своя модель')} hint={tx('Точный идентификатор модели у сервиса — если её нет в списке. Она встанет первой.')} wide>
            <div className="key-field two">
              <input className="text-input mono" placeholder={p.id === 'openrouter' ? 'anthropic/claude-fable-5.2' : 'claude-opus-4-8'} value={model} onChange={(e) => setModel(e.target.value)} />
              <button
                type="button"
                className="btn"
                disabled={model.trim() === (p.customModel ?? '')}
                onClick={() => {
                  const id = model.trim();
                  void send({ customModel: id }, id ? tx('Модель добавлена') : tx('Своя модель убрана')).then(() => {
                    if (!id) return;
                    useStore.setState({ model: id });
                    saveSettings({ model: id });
                  });
                }}
              >
                {tx('Сохранить')}
              </button>
            </div>
          </Row>
          <Row label={tx('Адрес сервера')} hint={tx('Менять нужно, только если сервис сменил адрес. По умолчанию: {0}', p.defaultBaseUrl)} wide>
            <div className="key-field two">
              <input className="text-input mono" value={url} onChange={(e) => setUrl(e.target.value)} />
              <button type="button" className="btn" disabled={url.trim() === (p.baseUrl ?? '')} onClick={() => void send({ baseUrl: url.trim() }, tx('Адрес сохранён'))}>{tx('Сохранить')}</button>
              {p.baseUrl !== p.defaultBaseUrl && <button type="button" className="btn ghost" onClick={() => void send({ baseUrl: '' }, tx('Адрес сброшен'))}>{tx('По умолчанию')}</button>}
            </div>
          </Row>
        </>
      )}
    </>
  );
}

interface SttInfo { languages: { id: string; title: string }[]; qualities: { id: string; title: string; mb: number }[]; language: string; quality: string }
interface VoiceInfo { id: string; engine: string; title: string; about: string; installed: boolean; mb?: number }

function SpeechRows() {
  const s = useServerSettings();
  const stt = useRemote<SttInfo>('/api/stt/info');
  const voices = useRemote<{ voices: VoiceInfo[]; defaultVoice: string }>('/api/tts/voices', s ? Number(Boolean(s.hasOpenaiKey)) + 2 * Number(Boolean(s.hasElevenlabsKey)) : 0);
  const set = (patch: Record<string, unknown>) => void writeServer(patch).catch((e) => getState().toast((e as Error).message, 'error'));
  return (
    <>
      <Row label={tx('Язык речи')} hint={tx('Для субтитров и поиска слов-паразитов. Распознавание идёт на этом компьютере.')}>
        {stt ? <Select value={s?.sttLanguage || stt.language} options={stt.languages.map((l) => ({ value: l.id, label: td(l.title) }))} onChange={(v) => set({ sttLanguage: v })} /> : <span className="dim">…</span>}
      </Row>
      <Row label={tx('Качество распознавания')} hint={tx('Точнее — дольше и требует скачать модель побольше (один раз).')}>
        {stt ? <Select value={s?.sttQuality || stt.quality} options={stt.qualities.map((q) => ({ value: q.id, label: `${td(q.title)} · ${tx('{0} МБ', q.mb)}` }))} onChange={(v) => set({ sttQuality: v })} /> : <span className="dim">…</span>}
      </Row>
      <Row label={tx('Голос озвучки по умолчанию')} hint={tx('Облачные голоса появятся здесь, когда задан ключ OpenAI или ElevenLabs.')}>
        {voices ? (
          <Select
            value={s?.ttsVoice || voices.defaultVoice}
            options={voices.voices.map((v) => ({ value: v.id, label: `${td(v.title)}${v.engine === 'piper' && !v.installed ? tx(' · скачается {0} МБ', v.mb) : ''}` }))}
            onChange={(v) => set({ ttsVoice: v })}
          />
        ) : <span className="dim">…</span>}
      </Row>
    </>
  );
}

function ServiceRows() {
  const s = useServerSettings();
  return (
    <>
      <KeyField name="openaiApiKey" has={s?.hasOpenaiKey} label="OpenAI" placeholder="sk-…" hint={tx('Картинки и облачные голоса, если они не идут через аккаунт ChatGPT.')} />
      <KeyField name="elevenlabsApiKey" has={s?.hasElevenlabsKey} label="ElevenLabs" placeholder={tx('Ключ ElevenLabs')} hint={tx('Облачные голоса ElevenLabs для озвучки.')} />
      <KeyField name="pexelsApiKey" has={s?.hasPexelsKey} label="Pexels" placeholder={tx('Ключ Pexels')} hint={tx('Поиск видео и фото на стоках. Бесплатный ключ: pexels.com/api')} />
      <KeyField name="pixabayApiKey" has={s?.hasPixabayKey} label="Pixabay" placeholder={tx('Ключ Pixabay')} hint={tx('Ещё один бесплатный сток: pixabay.com/api/docs. Достаточно одного из двух.')} />
      <Row label={tx('Бесплатный генератор картинок')} hint={tx('Pollinations: без ключа, но с их значком в углу, до 1024 px и с паузой около 45 с между картинками. Описание картинки уходит на их сервер.')}>
        <Toggle value={Boolean(s?.freeImages)} onChange={(v) => void writeServer({ freeImages: v })} />
      </Row>
      <p className="set-note">{tx('Ключи хранятся только на этом компьютере и никуда не отправляются, кроме самого сервиса.')}</p>
    </>
  );
}

function ExportRows() {
  const quality = usePrefs((p) => p.exportQuality);
  const gpu = usePrefs((p) => p.exportGpu);
  const enc = useRemote<{ encoder: string }>('/api/export/encoder');
  const hw = enc && enc.encoder !== 'libx264';
  return (
    <>
      <Row label={tx('Качество по умолчанию')} hint={tx('С чего начинается окно экспорта. Площадку и размер можно выбрать там же.')}>
        <Select<ExportQuality> value={quality} options={[{ value: 'high', label: tx('Высокое — для публикации') }, { value: 'normal', label: tx('Обычное') }, { value: 'draft', label: tx('Черновик — маленький файл') }]} onChange={(v) => setPref('exportQuality', v)} />
      </Row>
      <Row
        label={tx('Кодировать на видеокарте')}
        hint={enc ? (hw ? tx('Найден кодировщик {0} — экспорт в несколько раз быстрее.', enc.encoder.replace('h264_', '')) : tx('Подходящая видеокарта не найдена — кодирует процессор.')) : '…'}
      >
        <Toggle value={gpu && hw !== false} onChange={(v) => setPref('exportGpu', v)} />
      </Row>
      <Row label={tx('Куда сохраняется видео')} hint={tx('В папку проекта, подпапка exports. После экспорта есть кнопка «Показать в папке».')} />
    </>
  );
}

function KeysTable({ query }: { query: string }) {
  const q = query.trim().toLowerCase();
  const groups = SHORTCUT_GROUPS.map((g) => ({ ...g, items: q ? g.items.filter(([a, b]) => `${a} ${b} ${g.title}`.toLowerCase().includes(q)) : g.items })).filter((g) => g.items.length);
  return (
    <div className="keys-table">
      {groups.map((g) => (
        <section key={g.title}>
          <h4>{g.title}</h4>
          {g.items.map(([what, keys]) => (
            <div key={what} className="keys-row">
              <span>{what}</span>
              <span className="keys-combo">{keys.split(' / ').map((k) => <kbd key={k}>{k}</kbd>)}</span>
            </div>
          ))}
        </section>
      ))}
      {!q && <p className="set-note">{tx('Клавиши работают по их месту на клавиатуре, поэтому не зависят от раскладки.')}</p>}
    </div>
  );
}

function AboutPage() {
  return (
    <div className="about">
      <span className="about-logo" />
      <div>
        <h3>RikiddoFrame <small>{tx('версия {0}', version)}</small></h3>
        <p>{tx('Видеоредактор, в котором основную работу делает AI: режет, расставляет клипы, пишет титры и анимации, а готовые вещи сохраняет в библиотеку, чтобы не тратить токены дважды.')}</p>
        <div className="about-actions">
          <button type="button" className="btn" onClick={openRepo}>{tx('Страница проекта')}</button>
          <button type="button" className="btn" onClick={revealDataDir}><FolderOpen size={14} /> {tx('Папка с данными')}</button>
        </div>
        <p className="set-note">{REPO_URL.replace('https://', '')}</p>
      </div>
    </div>
  );
}

// ---------- каркас окна ----------

interface Entry { id: string; label: string; hint?: string; desktop?: boolean; node: () => ReactNode }
interface Page { id: string; title: string; icon: typeof Info; groups?: { title?: string; entries: Entry[] }[]; custom?: (query: string) => ReactNode; keywords?: string }

const PAGES: Page[] = [
  {
    id: 'general',
    title: tx('Общие'),
    icon: SlidersHorizontal,
    groups: [
      {
        entries: [
          { id: 'lang', label: tx('Язык интерфейса'), hint: 'language english русский', node: () => <LanguageRow /> },
          { id: 'startup', label: tx('При запуске'), hint: tx('Открыть последний проект'), node: () => <StartupRow /> },
        ],
      },
      {
        title: tx('Хранилище'),
        entries: [
          { id: 'data', label: tx('Папка с данными'), hint: tx('проекты, медиа, библиотека и скачанные модели'), node: () => <DataRow /> },
          { id: 'autosave', label: tx('Автосохранение'), hint: tx('Проект сохраняется сам через долю секунды после каждого изменения. Ctrl+S сохраняет сразу.'), node: () => <Row label={tx('Автосохранение')} hint={tx('Проект сохраняется сам через долю секунды после каждого изменения. Ctrl+S сохраняет сразу.')}><span className="set-badge"><Check size={12} /> {tx('включено')}</span></Row> },
        ],
      },
    ],
  },
  {
    id: 'appearance',
    title: tx('Внешний вид'),
    icon: Palette,
    groups: [
      {
        entries: [
          { id: 'accent', label: tx('Акцентный цвет'), hint: tx('Интерфейс серый, а цвет моря — только у кнопок, выделения и плейхеда.'), node: () => <AccentRow /> },
          { id: 'scale', label: tx('Масштаб интерфейса'), hint: tx('Размер всех надписей и кнопок — для больших и маленьких экранов.'), desktop: true, node: () => <ScaleRow /> },
        ],
      },
    ],
  },
  {
    id: 'playback',
    title: tx('Превью и таймлайн'),
    icon: MonitorPlay,
    groups: [
      { title: tx('Превью'), entries: [{ id: 'preview', label: tx('Качество превью'), hint: `${tx('Разметка кадра')} ${tx('Безопасные зоны')} ${tx('Сетка третей')}`, node: () => <PreviewRows /> }] },
      { title: tx('Таймлайн'), entries: [{ id: 'timeline', label: tx('Прилипание'), hint: tx('Просмотр по наведению'), node: () => <TimelineRows /> }] },
    ],
  },
  {
    id: 'ai',
    title: 'AI',
    icon: Sparkles,
    groups: [{ entries: [{ id: 'ai', label: tx('Подключение AI'), hint: `Claude ChatGPT OpenRouter AgentRouter API ${tx('Модель')} ${tx('Своя модель')} ${tx('Доступ в интернет')} ${tx('Мой стиль')}`, node: () => <AiRows /> }] }],
  },
  {
    id: 'speech',
    title: tx('Речь и озвучка'),
    icon: Mic,
    groups: [{ entries: [{ id: 'speech', label: tx('Язык речи'), hint: `${tx('Качество распознавания')} ${tx('Голос озвучки по умолчанию')} ${tx('Субтитры по речи')}`, node: () => <SpeechRows /> }] }],
  },
  {
    id: 'services',
    title: tx('Ключи и сервисы'),
    icon: KeyRound,
    groups: [{ entries: [{ id: 'services', label: 'OpenAI ElevenLabs Pexels Pixabay', hint: `${tx('Бесплатный генератор картинок')} Pollinations API`, node: () => <ServiceRows /> }] }],
  },
  {
    id: 'export',
    title: tx('Экспорт'),
    icon: Download,
    groups: [{ entries: [{ id: 'export', label: tx('Качество по умолчанию'), hint: `${tx('Кодировать на видеокарте')} ${tx('Куда сохраняется видео')} GPU NVENC`, node: () => <ExportRows /> }] }],
  },
  { id: 'keys', title: tx('Горячие клавиши'), icon: Keyboard, custom: (q) => <KeysTable query={q} />, keywords: SHORTCUT_GROUPS.flatMap((g) => g.items.flat()).join(' ') },
  { id: 'about', title: tx('О программе'), icon: Info, custom: () => <AboutPage />, keywords: `RikiddoFrame ${tx('версия {0}', version)}` },
];

function PageBody({ page, query }: { page: Page; query: string }) {
  const desktop = Boolean(window.rikiddo);
  if (page.custom) return <>{page.custom(query)}</>;
  return (
    <>
      {page.groups!.map((g, i) => {
        const entries = g.entries.filter((e) => !e.desktop || desktop);
        if (!entries.length) return null;
        return (
          <section key={i} className="set-group">
            {g.title && <h4>{g.title}</h4>}
            {entries.map((e) => <div key={e.id} className="set-entry">{e.node()}</div>)}
          </section>
        );
      })}
    </>
  );
}

const matches = (text: string, q: string) => text.toLowerCase().includes(q);

export function SettingsDialog() {
  const initial = useStore((s) => s.settingsPage);
  const [pageId, setPageId] = useState(PAGES.some((p) => p.id === initial) ? initial : 'general');
  const [query, setQuery] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  const close = () => {
    cache.clear();
    useStore.setState({ dialog: null });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    bodyRef.current?.scrollTo(0, 0);
  }, [pageId]);

  const q = query.trim().toLowerCase();
  const found = useMemo(() => {
    if (!q) return null;
    return PAGES.filter((p) => {
      if (matches(p.title, q) || (p.keywords && matches(p.keywords, q))) return true;
      return p.groups?.some((g) => g.entries.some((e) => matches(`${e.label} ${e.hint ?? ''} ${g.title ?? ''}`, q)));
    });
  }, [q]);
  const page = PAGES.find((p) => p.id === pageId)!;

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal settings" role="dialog" aria-modal="true" aria-label={tx('Настройки')}>
        <nav className="set-nav">
          <div className="search set-search">
            <Search size={14} />
            <input autoFocus placeholder={tx('Поиск настроек')} value={query} onChange={(e) => setQuery(e.target.value)} />
            {query && <button type="button" className="set-clear" aria-label={tx('Очистить')} onClick={() => setQuery('')}><X size={13} /></button>}
          </div>
          {PAGES.map((p) => {
            const dim = found && !found.includes(p);
            return (
              <button
                key={p.id}
                type="button"
                className={`set-nav-item${!found && p.id === pageId ? ' on' : ''}${dim ? ' dim' : ''}`}
                onClick={() => {
                  setQuery('');
                  setPageId(p.id);
                }}
              >
                <p.icon size={15} /> {p.title}
              </button>
            );
          })}
        </nav>
        <div className="set-main">
          <header className="set-head">
            <h2>{found ? tx('Найдено разделов: {0}', found.length) : page.title}</h2>
            <button type="button" className="icon-btn" onClick={close} aria-label={tx('Закрыть')} title={tx('Закрыть (Esc)')}><X size={16} /></button>
          </header>
          <div className="set-body" ref={bodyRef}>
            {found ? (
              found.length ? (
                found.map((p) => (
                  <div key={p.id} className="set-found">
                    <h3><p.icon size={14} /> {p.title}</h3>
                    <PageBody page={p} query={query} />
                  </div>
                ))
              ) : (
                <p className="dim">{tx('Ничего не нашлось — попробуйте другое слово.')}</p>
              )
            ) : (
              <PageBody page={page} query="" />
            )}
          </div>
          <footer className="set-foot">
            <span className="dim">{tx('Изменения применяются сразу.')}</span>
            <button
              type="button"
              className="btn ghost"
              title={tx('Вернуть внешний вид, превью, таймлайн и экспорт к исходным')}
              onClick={() => {
                if (window.confirm(tx('Вернуть настройки интерфейса к исходным? Ключи, аккаунты и проекты не затрагиваются.'))) resetPrefs();
              }}
            >
              <RotateCcw size={14} /> {tx('Сбросить настройки интерфейса')}
            </button>
          </footer>
        </div>
      </div>
    </div>
  );
}
