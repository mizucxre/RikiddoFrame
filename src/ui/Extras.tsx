// Блоки интерфейса для возможностей «поверх» базового монтажа:
// стоки, субтитры по речи, работа со звуком, переходы, правка слов субтитров.
import { useEffect, useState } from 'react';
import { Activity, AudioLines, Blend, Captions, Crop, Film, Image as ImageIcon, ImagePlus, LoaderCircle, ScanFace, Scissors, Search, Volume1, Wind, Unlink, Snowflake } from 'lucide-react';
import { api } from '../api';
import { getState, useStore } from '../state/store';
import { setTransition } from '../state/ops';
import { TRANSITION_TYPES, prevAdjacent } from '../engine/transitions';
import { saveSettings } from '../actions';
import { addCaptions, duckMusic, findBeats, importStock, normalizeLoudness, retimeWords, searchStock, type StockItem, type TimedWord } from '../features';
import { SFX_KINDS, addSfx, detachAudio, freezeFrame, splitByScenes } from '../features2';
import { DEFAULT_FILLERS, FRAME_FORMATS, autoReframe, cleanNote, cleanVoice, generateImage, projectAspect, removeFillers, type ImageAspect } from '../features2';
import { NumberField, Row, Section, Select, Toggle, formatDuration } from './kit';
import type { Clip } from '../types';
import { td, tx } from '../i18n';

const fail = (e: unknown) => getState().toast((e as Error).message, 'error');

// ---------- стоки ----------

export function StockPanel() {
  const [status, setStatus] = useState<{ pexels: boolean; pixabay: boolean } | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'video' | 'image'>('video');
  const [items, setItems] = useState<StockItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState('');
  const [pexels, setPexels] = useState('');
  const [pixabay, setPixabay] = useState('');
  const load = () => api<{ pexels: boolean; pixabay: boolean }>('/api/stock/status').then(setStatus).catch(fail);
  useEffect(() => {
    void load();
  }, []);

  const hasKey = Boolean(status && (status.pexels || status.pixabay));
  const find = async () => {
    if (!q.trim()) return;
    setBusy(true);
    try {
      setItems(await searchStock(q.trim(), kind, 18));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const take = async (item: StockItem) => {
    setLoading(item.id);
    try {
      await importStock(item, q.trim());
      getState().toast(tx('Добавлено в медиа проекта'), 'ok');
    } catch (e) {
      fail(e);
    } finally {
      setLoading('');
    }
  };
  const saveKeys = async () => {
    const body: Record<string, string> = {};
    if (pexels.trim()) body.pexelsApiKey = pexels.trim();
    if (pixabay.trim()) body.pixabayApiKey = pixabay.trim();
    if (!Object.keys(body).length) return;
    await api('/api/settings', { body }).catch(fail);
    setPexels('');
    setPixabay('');
    await load();
  };

  return (
    <div className="stock">
      {status && !hasKey && (
        <div className="stock-keys">
          <p className="hint">{tx('Для поиска нужен бесплатный ключ стока: pexels.com/api или pixabay.com/api/docs. Достаточно одного. Ключ хранится только на этом компьютере.')}</p>
          <input className="text-input" type="password" autoComplete="off" placeholder={tx('Ключ Pexels')} value={pexels} onChange={(e) => setPexels(e.target.value)} />
          <input className="text-input" type="password" autoComplete="off" placeholder={tx('Ключ Pixabay')} value={pixabay} onChange={(e) => setPixabay(e.target.value)} />
          <button type="button" className="btn primary" disabled={!pexels.trim() && !pixabay.trim()} onClick={() => void saveKeys()}>{tx('Сохранить ключ')}</button>
        </div>
      )}
      {hasKey && (
        <>
          <form className="url-row" onSubmit={(e) => { e.preventDefault(); void find(); }}>
            <div className="search">
              <Search size={14} />
              <input autoFocus placeholder={tx('Что найти (лучше по-английски)')} value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <button type="submit" className="btn primary" disabled={busy || !q.trim()}>{busy ? <LoaderCircle size={15} className="spin" /> : tx('Найти')}</button>
          </form>
          <div className="chips">
            <button type="button" className={`chip${kind === 'video' ? ' on' : ''}`} onClick={() => setKind('video')}><Film size={12} /> {tx('Видео')}</button>
            <button type="button" className={`chip${kind === 'image' ? ' on' : ''}`} onClick={() => setKind('image')}><ImageIcon size={12} /> {tx('Фото')}</button>
          </div>
          {items && items.length === 0 && <p className="hint">{tx('Ничего не нашлось — попробуйте другое слово.')}</p>}
          {items && items.length > 0 && (
            <div className="stock-grid">
              {items.map((it) => (
                <button key={it.id} type="button" className="stock-item" disabled={Boolean(loading)} onClick={() => void take(it)} title={tx('{0}{1} — нажмите, чтобы добавить в проект', it.source, it.author ? ` · ${it.author}` : '')}>
                  <img src={it.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" />
                  {it.duration > 0 && <span className="asset-dur">{formatDuration(it.duration)}</span>}
                  {loading === it.id && <span className="stock-wait"><LoaderCircle size={18} className="spin" /></span>}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ---------- субтитры по речи ----------

interface SttInfo { languages: { id: string; title: string }[]; qualities: { id: string; title: string; mb: number }[]; language: string; quality: string }

export function CaptionsBox() {
  const [info, setInfo] = useState<SttInfo | null>(null);
  const [language, setLanguage] = useState('russian');
  const [quality, setQuality] = useState('fast');
  const [busy, setBusy] = useState(false);
  const selected = useStore((s) => s.selection.length);
  useEffect(() => {
    api<SttInfo>('/api/stt/info')
      .then((d) => {
        setInfo(d);
        setLanguage(d.language);
        setQuality(d.quality);
      })
      .catch(() => {});
  }, []);

  const run = async () => {
    setBusy(true);
    try {
      saveSettings({ sttLanguage: language, sttQuality: quality });
      const r = await addCaptions({ language, quality });
      getState().toast(tx('Субтитры готовы: слов — {0}', r.words), 'ok');
      getState().select(r.ids.slice(0, 1));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="captions-box">
      <h4><Captions size={15} /> {tx('Субтитры по речи')}</h4>
      <p className="hint">{tx('Программа слушает голос в клипе и ставит субтитры точно по словам. Распознавание идёт на вашем компьютере; модель скачивается один раз.')}</p>
      <Row label={tx('Язык речи')}>
        <Select value={language} options={(info?.languages ?? [{ id: 'russian', title: tx('Русский') }]).map((l) => ({ value: l.id, label: l.title }))} onChange={setLanguage} />
      </Row>
      <Row label={tx('Модель')}>
        <Select value={quality} options={(info?.qualities ?? [{ id: 'fast', title: tx('Быстрая'), mb: 75 }]).map((m) => ({ value: m.id, label: tx('{0} · {1} МБ', td(m.title), m.mb) }))} onChange={setQuality} />
      </Row>
      <button type="button" className="btn primary wide" disabled={busy} onClick={() => void run()}>
        {busy ? <><LoaderCircle size={15} className="spin" /> {tx('Распознаю речь…')}</> : <><Captions size={15} /> {selected ? tx('Субтитры для выделенного') : tx('Субтитры для всего ролика')}</>}
      </button>
    </div>
  );
}

/** Правка слов субтитров: меняете текст — время слов сохраняется */
export function WordsField({ value, onChange }: { value: unknown; onChange: (v: string) => void }) {
  let words: TimedWord[] = [];
  try {
    words = JSON.parse(String(value || '[]')) as TimedWord[];
  } catch {
    words = [];
  }
  const text = words.map((w) => w[2]).join(' ');
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <textarea
      className="text-input"
      rows={Math.min(10, Math.max(3, Math.ceil(text.length / 34)))}
      value={draft ?? text}
      spellCheck={false}
      title={tx('Исправьте слова — их время на экране сохранится')}
      onFocus={() => {
        setDraft(text);
        getState().gestureStart();
      }}
      onBlur={() => {
        setDraft(null);
        getState().gestureEnd();
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(JSON.stringify(retimeWords(words, e.target.value)));
      }}
    />
  );
}

// ---------- звук ----------

export function AudioTools({ clip }: { clip: Clip }) {
  const [busy, setBusy] = useState('');
  const keys = clip.keyframes.volume?.length ?? 0;
  const run = async (name: string, fn: () => Promise<string>) => {
    setBusy(name);
    try {
      getState().toast(await fn(), 'ok');
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="tool-buttons">
      {keys > 0 && (
        <p className="hint">
          {tx('Громкость меняется по ключам (')}{keys}).{' '}
          <button type="button" className="link-btn" onClick={() => getState().commit((d) => void delete d.clips.find((x) => x.id === clip.id)?.keyframes.volume)}>{tx('убрать')}</button>
        </p>
      )}
      {clip.type === 'audio' && (
        <button type="button" className="btn" disabled={Boolean(busy)} title={tx('Музыка сама становится тише, когда в других клипах звучит голос')} onClick={() => void run('duck', async () => tx('Музыка приглушена под голос: участков речи — {0}', (await duckMusic({ musicIds: [clip.id] })).ranges))}>
          {busy === 'duck' ? <LoaderCircle size={14} className="spin" /> : <Volume1 size={14} />} {tx('Тише под голос')}
        </button>
      )}
      <button type="button" className="btn" disabled={Boolean(busy)} title={tx('Подогнать громкость клипа под привычный для соцсетей уровень')} onClick={() => void run('norm', async () => tx('Громкость выровнена: {0}×', (await normalizeLoudness({ ids: [clip.id] }))[0]?.volume ?? 1))}>
        {busy === 'norm' ? <LoaderCircle size={14} className="spin" /> : <AudioLines size={14} />} {tx('Выровнять громкость')}
      </button>
      <button type="button" className="btn" disabled={Boolean(busy)} title={tx('Убрать шум и гул из записи: исходник клипа заменится копией с чистым звуком — во всех его кусках на таймлайне')} onClick={() => void run('clean', async () => cleanNote(await cleanVoice({ clipIds: [clip.id] })))}>
        {busy === 'clean' ? <LoaderCircle size={14} className="spin" /> : <Wind size={14} />} {tx('Убрать шум из голоса')}
      </button>
      <button type="button" className="btn" disabled={Boolean(busy)} title={tx('Найти доли в музыке и поставить метки на линейку — к ним прилипают клипы')} onClick={() => void run('beats', async () => { const r = await findBeats(clip.id, { markers: true }); return tx('Ритм: {0} уд/мин, меток — {1}', Math.round(r.bpm), r.beats.length); })}>
        {busy === 'beats' ? <LoaderCircle size={14} className="spin" /> : <Activity size={14} />} {tx('Найти ритм')}
      </button>
    </div>
  );
}

// ---------- переход ----------

export const TRANSITION_LABEL: Record<string, string> = {
  dissolve: tx('Растворение'), dipBlack: tx('Через чёрный'), dipWhite: tx('Вспышка'),
  pushLeft: tx('Сдвиг влево'), pushRight: tx('Сдвиг вправо'), pushUp: tx('Сдвиг вверх'), pushDown: tx('Сдвиг вниз'),
  wipeLeft: tx('Шторка влево'), wipeRight: tx('Шторка вправо'), wipeUp: tx('Шторка вверх'), wipeDown: tx('Шторка вниз'),
  iris: tx('Круг'), zoomIn: tx('Наезд'), zoomOut: tx('Отъезд'), whipLeft: tx('Рывок влево'), whipRight: tx('Рывок вправо'),
  spin: tx('Вращение'), blur: tx('Через размытие'), glitch: tx('Глитч'), pixelate: tx('Пиксели'),
};

/** Переход от предыдущего клипа к этому: стоит по центру стыка, клипы остаются на местах */
export function TransitionBox({ clip }: { clip: Clip }) {
  const project = useStore((s) => s.project);
  const prev = prevAdjacent(project, clip);
  if (!prev) return null;
  const cur = clip.transition;
  const apply = (type: string, duration: number) => {
    try {
      getState().commit((d) => void setTransition(d, clip.id, type, duration));
    } catch (e) {
      fail(e);
    }
  };
  return (
    <Section title={tx('Переход в начале клипа')} defaultOpen={Boolean(cur)}>
      <p className="hint">{tx('Переход от предыдущего клипа к этому. Стоит по центру стыка: клипы не сдвигаются, а доигрывают за свой край.')}</p>
      <div className="transition-grid">
        {TRANSITION_TYPES.map((t) => (
          <button key={t} type="button" className={`chip${cur?.type === t ? ' on' : ''}`} onClick={() => apply(t, cur?.duration ?? 0.5)}>{TRANSITION_LABEL[t] ?? t}</button>
        ))}
      </div>
      {cur && (
        <>
          <Row label={tx('Длительность')}><NumberField value={cur.duration} onChange={(v) => apply(cur.type, v)} min={0.1} max={5} step={0.1} suffix={tx('с')} /></Row>
          <button type="button" className="btn wide" onClick={() => getState().commit((d) => void delete d.clips.find((x) => x.id === clip.id)?.transition)}>
            <Blend size={15} /> {tx('Убрать переход')}
          </button>
        </>
      )}
    </Section>
  );
}

// ---------- слова-паразиты ----------

const FILLERS_KEY = 'rikiddo.fillers';

export function FillersBox() {
  const [list, setList] = useState(() => localStorage.getItem(FILLERS_KEY) || DEFAULT_FILLERS.join(', '));
  const [busy, setBusy] = useState(false);
  const selected = useStore((s) => s.selection.length);
  const run = async () => {
    setBusy(true);
    try {
      const words = list.split(',').map((s) => s.trim()).filter(Boolean);
      localStorage.setItem(FILLERS_KEY, words.join(', '));
      const r = await removeFillers({ words });
      getState().toast(r.removed.length ? tx('Вырезано слов-паразитов: {0} ({1} с). Вернуть — Ctrl+Z', r.removed.length, r.seconds) : tx('Слов-паразитов не нашлось'), 'ok');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="captions-box">
      <h4><Scissors size={15} /> {tx('Слова-паразиты')}</h4>
      <p className="hint">{tx('Находит в речи «э-э», «ну», «типа» и вырезает их вместе с паузой после. Список можно поправить — через запятую.')}</p>
      <textarea className="text-input" rows={2} spellCheck={false} value={list} onChange={(e) => setList(e.target.value)} />
      <button type="button" className="btn wide" disabled={busy} onClick={() => void run()}>
        {busy ? <><LoaderCircle size={15} className="spin" /> {tx('Слушаю речь…')}</> : <><Scissors size={15} /> {selected ? tx('Вырезать в выделенном') : tx('Вырезать во всём ролике')}</>}
      </button>
    </div>
  );
}

// ---------- картинка по описанию ----------

const ASPECT_LABEL: Record<ImageAspect, string> = { portrait: tx('Вертикальная'), landscape: tx('Горизонтальная'), square: tx('Квадрат') };

interface ImageStatus { ready: boolean; chatgpt: boolean; chatgptNoTool: boolean; openai: boolean; free: boolean }

export function ImagePanel() {
  const [status, setStatus] = useState<ImageStatus | null>(null);
  const [prompt, setPrompt] = useState('');
  const [aspect, setAspect] = useState<ImageAspect>(() => projectAspect(getState().project));
  const [busy, setBusy] = useState(false);
  const load = () => api<ImageStatus>('/api/image/status').then(setStatus).catch(() => setStatus(null));
  useEffect(() => {
    void load();
  }, []);
  const run = async () => {
    setBusy(true);
    try {
      await generateImage({ prompt, aspect });
      getState().toast(tx('Картинка добавлена в медиа проекта'), 'ok');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
      void load();
    }
  };
  const setFree = async (on: boolean) => {
    await api('/api/settings', { body: { freeImages: on } }).catch(fail);
    await load();
  };
  const paid = Boolean(status && (status.chatgpt || status.openai));
  return (
    <div className="stock">
      {status && !paid && (
        <>
          <p className="hint">
            {status.chatgptNoTool
              ? tx('У моделей вашего аккаунта ChatGPT сейчас нет генератора картинок.')
              : tx('Картинки рисует ChatGPT: войдите в его аккаунт в панели AI.')}{' '}
            {tx('Подойдёт и ключ OpenAI — он задаётся в окне «Озвучка текста».')}
          </p>
          <label className="free-toggle">
            <Toggle value={status.free} onChange={(v) => void setFree(v)} />
            <span>
              <b>{tx('Бесплатный генератор')}</b>
              <small>{tx('Pollinations: без ключа, но с их значком в углу, до 1024 px и с паузой около 45 с между картинками. Описание картинки уходит на их сервер.')}</small>
            </span>
          </label>
        </>
      )}
      <textarea className="text-input" rows={3} autoFocus placeholder={tx('Что нарисовать: сюжет, стиль, свет')} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      <div className="chips">
        {(Object.keys(ASPECT_LABEL) as ImageAspect[]).map((a) => (
          <button key={a} type="button" className={`chip${aspect === a ? ' on' : ''}`} onClick={() => setAspect(a)}>{ASPECT_LABEL[a]}</button>
        ))}
      </div>
      <button type="button" className="btn primary" disabled={busy || !prompt.trim() || status?.ready === false} onClick={() => void run()}>
        {busy ? <><LoaderCircle size={15} className="spin" /> {tx('Рисую — около минуты…')}</> : <><ImagePlus size={15} /> {tx('Нарисовать')}</>}
      </button>
    </div>
  );
}

// ---------- формат кадра и автокадр ----------

const FORMAT_LABEL: Record<string, string> = { '9:16': tx('Вертикальный 9:16'), '16:9': tx('Горизонтальный 16:9'), '1:1': tx('Квадрат 1:1'), '4:5': tx('Портрет 4:5') };

function reframeNote(r: { clips: number; tracked: number; width: number; height: number }) {
  if (!r.clips) return tx('Кадр теперь {0}×{1}', r.width, r.height);
  return tx('Кадр {0}×{1}: клипов подогнано — {2}{3}', r.width, r.height, r.clips, r.tracked ? tx(', человек найден в {0}', r.tracked) : '');
}

/** Смена формата всего ролика: видео заполняет новый кадр и держит человека в центре */
export function FormatBox() {
  const w = useStore((s) => s.project.width), h = useStore((s) => s.project.height);
  const [busy, setBusy] = useState('');
  const run = async (format: string) => {
    setBusy(format);
    try {
      getState().toast(reframeNote(await autoReframe({ format })), 'ok');
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <Section title={tx('Формат кадра')}>
      <p className="hint">{tx('Сейчас')} {w}×{h}{tx('. При смене формата видео заполняет новый кадр и само держит человека в центре.')}</p>
      <div className="tool-buttons">
        {Object.entries(FRAME_FORMATS).map(([id, [fw, fh]]) => (
          <button key={id} type="button" className={`btn${w === fw && h === fh ? ' on' : ''}`} disabled={Boolean(busy)} onClick={() => void run(id)}>
            {busy === id ? <LoaderCircle size={14} className="spin" /> : <Crop size={14} />} {FORMAT_LABEL[id] ?? id}
          </button>
        ))}
      </div>
    </Section>
  );
}

/** Автокадр для одного клипа: подогнать под текущий кадр и держать человека в центре */
export function ReframeButton({ clip }: { clip: Clip }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await autoReframe({ clipIds: [clip.id] });
      getState().toast(r.tracked ? tx('Клип заполняет кадр и держит человека в центре') : tx('Клип заполняет кадр; человека в нём не нашлось — стоит по центру'), 'ok');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="btn wide" disabled={busy} title={tx('Клип заполнит кадр и будет плавно ехать за человеком')} onClick={() => void run()}>
      {busy ? <><LoaderCircle size={15} className="spin" /> {tx('Ищу человека в кадре…')}</> : <><ScanFace size={15} /> {tx('Автокадр: держать человека в кадре')}</>}
    </button>
  );
}

// ---------- действия с видеоклипом ----------

export function VideoTools({ clip, hasAudio }: { clip: Clip; hasAudio: boolean }) {
  const [busy, setBusy] = useState('');
  const run = async (name: string, fn: () => Promise<string> | string) => {
    setBusy(name);
    try {
      getState().toast(await fn(), 'ok');
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <Section title={tx('Действия с видео')} defaultOpen={false}>
      <div className="tool-buttons">
        {hasAudio && !clip.muted && (
          <button type="button" className="btn" disabled={Boolean(busy)} title={tx('Звук переедет отдельным клипом на аудиодорожку: его края можно двигать независимо от картинки (J- и L-склейки)')} onClick={() => void run('detach', () => { detachAudio([clip.id]); return tx('Звук отделён на аудиодорожку'); })}>
            <Unlink size={14} /> {tx('Отделить звук')}
          </button>
        )}
        <button type="button" className="btn" disabled={Boolean(busy)} title={tx('Найти в клипе смены планов и разрезать по ним')} onClick={() => void run('scenes', async () => { const r = await splitByScenes(clip.id); return r.cuts.length ? tx('Разрезано по сменам сцен: {0}', r.cuts.length) : tx('Смен сцен в клипе не нашлось'); })}>
          {busy === 'scenes' ? <LoaderCircle size={14} className="spin" /> : <Scissors size={14} />} {tx('Разрезать по сменам сцен')}
        </button>
        <button type="button" className="btn" disabled={Boolean(busy)} title={tx('Кадр под плейхедом замрёт на 2 секунды; длительность потом меняется как у обычного клипа')} onClick={() => void run('freeze', async () => { const r = await freezeFrame({ clipId: clip.id }); return tx('Стоп-кадр {0} с', r.duration); })}>
          {busy === 'freeze' ? <LoaderCircle size={14} className="spin" /> : <Snowflake size={14} />} {tx('Стоп-кадр на плейхеде')}
        </button>
      </div>
    </Section>
  );
}

// ---------- звуковые эффекты ----------

export function SfxPanel() {
  const [busy, setBusy] = useState('');
  const add = async (kind: string) => {
    setBusy(kind);
    try {
      await addSfx(kind, { start: getState().time });
    } catch (e) {
      fail(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="stock">
      <p className="hint">{tx('Звук встаёт на аудиодорожку в точке плейхеда. Эффекты создаются на вашем компьютере — без скачивания.')}</p>
      <div className="sfx-grid">
        {SFX_KINDS.map((s) => (
          <button key={s.id} type="button" className="btn" disabled={Boolean(busy)} onClick={() => void add(s.id)}>
            {busy === s.id ? <LoaderCircle size={14} className="spin" /> : <AudioLines size={14} />} {s.title}
          </button>
        ))}
      </div>
    </div>
  );
}
