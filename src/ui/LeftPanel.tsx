import { useEffect, useMemo, useRef, useState } from 'react';
import { AlignCenter, AlignLeft, AlignRight, AudioLines, BookMarked, ChevronDown, Diamond, Film, FolderOpen, Image as ImageIcon, ImagePlus, Link2, Images, Mic, MicVocal, MonitorUp, Play, Plus, Search, SlidersHorizontal, Sparkles, Trash2, Type, Upload, Wand2, X, Zap, Music2 } from 'lucide-react';
import { getState, useStore, type LeftTab } from '../state/store';
import {
  ANIM_TYPES, BLEND_MODES, DEFAULT_FILTERS, FONTS, KF_PROPS, assignProps, hasMedia, isVisual, updateClip,
} from '../state/ops';
import {
  addAssetToTimeline, addTextClip, deleteAsset, deleteLibraryItem, deleteSelection, importFiles, importFromUrl,
  libraryItemFromClips, saveLibraryItem, useLibraryItem,
} from '../actions';
import { requestCapture } from '../capture';
import { componentHost } from '../engine/sandbox';
import { evalKeyframes } from '../engine/ease';
import { ColorField, IconButton, NumberField, Row, Section, Select, Slider, TextField, Toggle, edit, formatDuration } from './kit';
import { PopOutButton } from './Dock';
import { SfxPanel, VideoTools } from './Extras';
import { AudioTools, CaptionsBox, FillersBox, FormatBox, ImagePanel, ReframeButton, StockPanel, TransitionBox, WordsField } from './Extras';
import type { AnimType, Asset, Clip, Filters, KfProp, LibItem, ParamDef, TextStyle } from '../types';
import { td, tx } from '../i18n';

const fail = (e: unknown) => getState().toast((e as Error).message, 'error');

// ---------- медиа ----------

function AssetCard({ asset, used }: { asset: Asset; used: number }) {
  const Icon = asset.kind === 'video' ? Film : asset.kind === 'image' ? ImageIcon : AudioLines;
  return (
    <div
      className="asset"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-rikiddo-asset', asset.id);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onDoubleClick={() => addAssetToTimeline(asset.id)}
      title={tx('{0}\nДвойной клик — добавить в конец, или перетащите на таймлайн', asset.name)}
    >
      <div className="asset-thumb">
        {asset.thumb ? <img src={asset.thumb} alt="" draggable={false} /> : <Icon size={26} />}
        {asset.duration > 0 && <span className="asset-dur">{formatDuration(asset.duration)}</span>}
        <span className="asset-kind"><Icon size={11} /></span>
        <div className="asset-actions">
          <IconButton title={tx('Добавить на таймлайн')} onClick={() => addAssetToTimeline(asset.id)}><Plus size={15} /></IconButton>
          <IconButton
            title={tx('Убрать из проекта')}
            onClick={() => {
              if (used && !window.confirm(tx('«{0}» используется на таймлайне ({1}). Убрать вместе с клипами?', asset.name, used))) return;
              deleteAsset(asset.id);
            }}
          >
            <Trash2 size={14} />
          </IconButton>
        </div>
      </div>
      <span className="asset-name">{asset.name}</span>
    </div>
  );
}

type SourceId = 'files' | 'url' | 'stock' | 'image' | 'sfx' | 'screen' | 'mic' | 'voice';

/** Откуда можно взять материал — всё собрано в одном меню кнопки «Добавить» */
const SOURCES: { id: SourceId; title: string; hint: string; icon: typeof Film }[] = [
  { id: 'files', title: tx('Файлы с компьютера'), hint: tx('видео, звук, картинки'), icon: Upload },
  { id: 'url', title: tx('По ссылке'), hint: tx('прямая ссылка на файл'), icon: Link2 },
  { id: 'stock', title: tx('Стоки'), hint: tx('бесплатные видео и фото'), icon: Images },
  { id: 'image', title: tx('Нарисовать картинку'), hint: tx('по описанию, через ChatGPT'), icon: ImagePlus },
  { id: 'sfx', title: tx('Звуковой эффект'), hint: tx('вжух, удар, нарастание…'), icon: Music2 },
  { id: 'screen', title: tx('Запись экрана'), hint: tx('весь экран или одно окно'), icon: MonitorUp },
  { id: 'mic', title: tx('Микрофон'), hint: tx('записать свой голос'), icon: Mic },
  { id: 'voice', title: tx('Озвучка текста'), hint: tx('текст прочитает голос'), icon: MicVocal },
];

function MediaTab() {
  const assets = useStore((s) => s.project.assets);
  const clips = useStore((s) => s.project.clips);
  const imports = useStore((s) => s.imports);
  const fileRef = useRef<HTMLInputElement>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [over, setOver] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  const [imageOpen, setImageOpen] = useState(false);
  const [sfxOpen, setSfxOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // меню закрывается по клику мимо и по Escape (панель может жить и в отдельном окне)
  useEffect(() => {
    if (!menuOpen) return;
    const doc = menuRef.current?.ownerDocument ?? document;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    doc.addEventListener('pointerdown', onDown);
    doc.addEventListener('keydown', onKey);
    return () => {
      doc.removeEventListener('pointerdown', onDown);
      doc.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const pick = (id: SourceId) => {
    setMenuOpen(false);
    if (id === 'files') fileRef.current?.click();
    else if (id === 'url' || id === 'stock' || id === 'image' || id === 'sfx') {
      setSfxOpen(id === 'sfx');
      // под кнопкой открыта одна панель за раз
      setUrlOpen(id === 'url');
      setStockOpen(id === 'stock');
      setImageOpen(id === 'image');
    } else if (id === 'screen') void requestCapture({ by: 'user', mode: 'video', duration: 30 }).catch(fail);
    else if (id === 'mic') void requestCapture({ by: 'user', mode: 'audio', duration: 120 }).catch(fail);
    else useStore.setState({ dialog: 'voice' });
  };

  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of clips) if (c.assetId) m.set(c.assetId, (m.get(c.assetId) ?? 0) + 1);
    return m;
  }, [clips]);

  const submitUrl = async () => {
    const value = url.trim();
    if (!value) return;
    setUrl('');
    setUrlOpen(false);
    try {
      await importFromUrl(value);
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div
      className={`tab-body${over ? ' drop-over' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void importFiles([...e.dataTransfer.files]);
      }}
    >
      <div className="add-wrap" ref={menuRef}>
        <button type="button" className="btn primary add-btn" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
          <Plus size={16} /> {tx('Добавить')}
          <ChevronDown size={15} className={`add-chev${menuOpen ? ' open' : ''}`} />
        </button>
        {menuOpen && (
          <div className="menu" role="menu">
            {SOURCES.map((s) => (
              <button key={s.id} type="button" role="menuitem" className="menu-item" onClick={() => pick(s.id)}>
                <s.icon size={17} />
                <span>
                  <b>{s.title}</b>
                  <small>{s.hint}</small>
                </span>
              </button>
            ))}
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          accept="video/*,audio/*,image/*,.mkv,.mov,.avi,.webm,.flac,.heic"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) void importFiles(files);
          }}
        />
      </div>
      {urlOpen && (
        <form className="url-row" onSubmit={(e) => { e.preventDefault(); void submitUrl(); }}>
          <input className="text-input" autoFocus placeholder="https://…/video.mp4" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button type="submit" className="btn primary">{tx('Скачать')}</button>
          <IconButton title={tx('Закрыть')} onClick={() => setUrlOpen(false)}><X size={15} /></IconButton>
        </form>
      )}
      {stockOpen && (
        <div className="source-panel">
          <div className="source-head">
            <b><Images size={14} /> {tx('Стоки')}</b>
            <IconButton title={tx('Закрыть поиск по стокам')} onClick={() => setStockOpen(false)}><X size={15} /></IconButton>
          </div>
          <StockPanel />
        </div>
      )}
      {imageOpen && (
        <div className="source-panel">
          <div className="source-head">
            <b><ImagePlus size={14} /> {tx('Картинка по описанию')}</b>
            <IconButton title={tx('Закрыть')} onClick={() => setImageOpen(false)}><X size={15} /></IconButton>
          </div>
          <ImagePanel />
        </div>
      )}
      {sfxOpen && (
        <div className="source-panel">
          <div className="source-head">
            <b><Music2 size={14} /> {tx('Звуковые эффекты')}</b>
            <IconButton title={tx('Закрыть')} onClick={() => setSfxOpen(false)}><X size={15} /></IconButton>
          </div>
          <SfxPanel />
        </div>
      )}
      {imports.map((j) => (
        <div key={j.id} className="import-job">
          <span className="import-name">{j.name}</span>
          <span className="import-note">{j.note}{j.progress < 1 ? ` ${Math.round(j.progress * 100)}%` : '…'}</span>
          <span className="import-bar"><i style={{ width: `${Math.round(j.progress * 100)}%` }} className={j.progress >= 1 ? 'busy' : ''} /></span>
        </div>
      ))}
      {assets.length === 0 && imports.length === 0 ? (
        <div className="empty">
          <FolderOpen size={28} />
          <p>{tx('Здесь будут исходники проекта.')}</p>
          <p className="dim">{tx('Перетащите файлы сюда, нажмите «Добавить» — или попросите AI найти нужное в интернете.')}</p>
        </div>
      ) : (
        <div className="asset-grid">
          {assets.map((a) => <AssetCard key={a.id} asset={a} used={usage.get(a.id) ?? 0} />)}
        </div>
      )}
    </div>
  );
}

// ---------- текст ----------

const TEXT_PRESETS: { name: string; sample: string; style: Partial<TextStyle>; extra?: Partial<Clip> }[] = [
  { name: tx('Заголовок'), sample: tx('Заголовок'), style: { content: tx('Заголовок'), weight: 800 } },
  { name: tx('Подпись'), sample: tx('Подпись помельче'), style: { content: tx('Подпись'), weight: 600 }, extra: { scale: 0.6 } },
  { name: tx('Субтитр'), sample: tx('СУБТИТР С ОБВОДКОЙ'), style: { content: tx('Субтитр'), font: 'Arial Black', weight: 900, upper: true, strokeWidth: 8, shadowBlur: 0, shadowY: 0 }, extra: { y: 0.76, scale: 0.8, animIn: { type: 'pop', duration: 0.18 } } },
  { name: tx('Плашка'), sample: tx('Текст на плашке'), style: { content: tx('Текст на плашке'), weight: 700, color: '#06202a', bg: '#38e8d4', shadowBlur: 0, shadowY: 0 }, extra: { scale: 0.7, animIn: { type: 'slideUp', duration: 0.3 } } },
  { name: tx('Печатная машинка'), sample: tx('Буква за буквой…'), style: { content: tx('Буква за буквой'), font: 'Consolas', weight: 700 }, extra: { scale: 0.7, animIn: { type: 'typewriter', duration: 1.2 } } },
];

function TextTab() {
  return (
    <div className="tab-body">
      <CaptionsBox />
      <FillersBox />
      <p className="hint">{tx('Обычный текст добавляется на плейхед. Оформление правится во вкладке «Свойства».')}</p>
      <div className="text-presets">
        {TEXT_PRESETS.map((p) => (
          <button key={p.name} type="button" className={`text-preset tp-${TEXT_PRESETS.indexOf(p)}`} onClick={() => addTextClip(p.style, p.extra)}>
            <span>{p.sample}</span>
            <small>{p.name}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------- библиотека ----------

const thumbCache = new Map<string, string>();

function LibThumb({ item }: { item: LibItem }) {
  const pw = useStore((s) => s.project.width), ph = useStore((s) => s.project.height);
  const key = `${item.id}:${item.updatedAt}:${pw}x${ph}`;
  const [src, setSrc] = useState(thumbCache.get(key) ?? '');
  useEffect(() => {
    if (item.kind !== 'component' || !item.code || thumbCache.has(key)) return;
    let alive = true;
    const dur = item.duration ?? 4;
    const params: Record<string, unknown> = {};
    for (const p of item.params ?? []) params[p.key] = p.default;
    componentHost
      .render({ code: item.code, t: Math.min(dur * 0.6, 1.4), dur, params, W: pw, H: ph, scale: 160 / Math.max(pw, ph) })
      .then((bmp) => {
        const c = document.createElement('canvas');
        c.width = bmp.width;
        c.height = bmp.height;
        c.getContext('2d')!.drawImage(bmp, 0, 0);
        bmp.close();
        const url = c.toDataURL('image/png');
        thumbCache.set(key, url);
        if (alive) setSrc(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [key]);
  if (item.kind === 'component') return <span className="lib-thumb checker">{src && <img src={src} alt="" draggable={false} />}</span>;
  const Icon = item.kind === 'preset' ? SlidersHorizontal : item.kind === 'effect' ? Wand2 : item.kind === 'script' ? Zap : BookMarked;
  return <span className={`lib-thumb kind-${item.kind}`}><Icon size={20} /></span>;
}

const KIND_LABEL: Record<LibItem['kind'], string> = { component: tx('Элемент'), preset: tx('Пресет'), template: tx('Шаблон'), effect: tx('Эффект'), script: tx('Команда') };
const KIND_HINT: Record<LibItem['kind'], string> = {
  component: tx('Вставить на плейхед (или перетащить на таймлайн)'),
  template: tx('Вставить на плейхед (или перетащить на таймлайн)'),
  preset: tx('Наложить на выделенные клипы'),
  effect: tx('Наложить на выделенные клипы'),
  script: tx('Выполнить команду'),
};

/** Команда из библиотеки: если у неё есть параметры, сначала показываем форму */
function ScriptForm({ item, onDone }: { item: LibItem; onDone: () => void }) {
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries((item.params ?? []).map((d) => [d.key, d.default])));
  return (
    <div className="script-form" onClick={(e) => e.stopPropagation()}>
      {(item.params ?? []).map((def) => (
        <Row key={def.key} label={td(def.label ?? def.key)}>
          <ParamField def={def} value={values[def.key]} onChange={(v) => setValues({ ...values, [def.key]: v })} />
        </Row>
      ))}
      <div className="save-actions">
        <button type="button" className="btn primary" onClick={() => { useLibraryItem(item, values); onDone(); }}><Play size={14} /> {tx('Выполнить')}</button>
        <button type="button" className="btn" onClick={onDone}>{tx('Отмена')}</button>
      </div>
    </div>
  );
}

function LibraryTab() {
  const library = useStore((s) => s.library);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'all' | LibItem['kind']>('all');
  const [formFor, setFormFor] = useState('');
  const activate = (item: LibItem) => {
    if (item.kind === 'script' && item.params?.length) setFormFor(formFor === item.id ? '' : item.id);
    else useLibraryItem(item);
  };
  const list = library.filter((x) => (kind === 'all' || x.kind === kind) && (!q || `${x.name} ${x.description} ${x.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="tab-body">
      <p className="hint">{tx('Всё, что сделал AI и что вы сохранили. Вставляется в один клик — без повторной генерации.')}</p>
      <div className="search">
        <Search size={14} />
        <input placeholder={tx('Поиск')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="chips">
        {(['all', 'component', 'effect', 'script', 'preset', 'template'] as const).map((k) => (
          <button key={k} type="button" className={`chip${kind === k ? ' on' : ''}`} onClick={() => setKind(k)}>
            {{ all: tx('Все'), component: tx('Элементы'), effect: tx('Эффекты'), script: tx('Команды'), preset: tx('Пресеты'), template: tx('Шаблоны') }[k]}
          </button>
        ))}
      </div>
      {list.length === 0 ? (
        <div className="empty">
          <BookMarked size={26} />
          <p>{library.length ? tx('Ничего не нашлось.') : tx('Библиотека пуста.')}</p>
          <p className="dim">{tx('Попросите AI: «сохрани это в библиотеку» — или сохраните клип из «Свойств».')}</p>
        </div>
      ) : (
        <div className="lib-list">
          {list.map((item) => (
            <div
              key={item.id}
              className="lib-item"
              draggable={item.kind === 'component' || item.kind === 'template'}
              onDragStart={(e) => e.dataTransfer.setData('application/x-rikiddo-lib', item.id)}
              onClick={() => activate(item)}
              title={KIND_HINT[item.kind]}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && activate(item)}
            >
              <LibThumb item={item} />
              <span className="lib-text">
                <b>{td(item.name)}</b>
                <small>{td(item.description)}</small>
                <i>{KIND_LABEL[item.kind]}{item.uses ? tx(' · использован {0}×', item.uses) : ''}</i>
              </span>
              <IconButton
                title={tx('Удалить из библиотеки')}
                className="lib-del"
                onClick={(e) => {
                  e.stopPropagation();
                  if (window.confirm(tx('Удалить «{0}» из библиотеки?', item.name))) void deleteLibraryItem(item.id).catch(fail);
                }}
              >
                <Trash2 size={14} />
              </IconButton>
              {formFor === item.id && <ScriptForm item={item} onDone={() => setFormFor('')} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- свойства ----------

const ANIM_LABEL: Record<AnimType, string> = {
  none: tx('Нет'), fade: tx('Проявление'), slideUp: tx('Снизу'), slideDown: tx('Сверху'), slideLeft: tx('Справа'), slideRight: tx('Слева'),
  zoomIn: tx('Увеличение'), zoomOut: tx('Уменьшение'), pop: tx('Хлопок'), blur: tx('Из размытия'), typewriter: tx('Печатная машинка'),
};
const KF_LABEL: Record<KfProp, string> = { x: tx('Положение X'), y: tx('Положение Y'), scale: tx('Масштаб'), rotation: tx('Поворот'), opacity: tx('Прозрачность'), volume: tx('Громкость') };
const FILTER_ROWS: { key: keyof Filters; label: string; min: number; max: number; step: number }[] = [
  { key: 'brightness', label: tx('Яркость'), min: 0, max: 2, step: 0.01 },
  { key: 'contrast', label: tx('Контраст'), min: 0, max: 2, step: 0.01 },
  { key: 'saturate', label: tx('Насыщенность'), min: 0, max: 3, step: 0.01 },
  { key: 'hue', label: tx('Оттенок'), min: -180, max: 180, step: 1 },
  { key: 'blur', label: tx('Размытие'), min: 0, max: 60, step: 0.5 },
  { key: 'grayscale', label: tx('Ч/б'), min: 0, max: 1, step: 0.01 },
  { key: 'sepia', label: tx('Сепия'), min: 0, max: 1, step: 0.01 },
];

function ParamField({ def, value, onChange }: { def: ParamDef; value: unknown; onChange: (v: unknown) => void }) {
  if (def.type === 'number') {
    const v = Number(value ?? def.default ?? 0);
    return def.min !== undefined && def.max !== undefined ? (
      <Slider value={v} onChange={onChange} min={def.min} max={def.max} step={def.step ?? 0.01} />
    ) : (
      <NumberField value={v} onChange={onChange} step={def.step ?? 1} min={def.min} max={def.max} />
    );
  }
  if (def.type === 'boolean') return <Toggle value={Boolean(value)} onChange={onChange} />;
  if (def.type === 'color') return <ColorField value={String(value ?? '')} onChange={onChange} />;
  if (def.type === 'words') return <WordsField value={value} onChange={onChange} />;
  if (def.type === 'select') return <Select value={String(value ?? '')} options={(def.options ?? []).map((o) => ({ value: o, label: td(o) }))} onChange={onChange} />;
  const s = String(value ?? '');
  return <TextField value={s} onChange={onChange} multiline={s.length > 28 || s.includes('\n')} rows={2} />;
}

function SaveToLibrary({ clip }: { clip: Clip }) {
  const [open, setOpen] = useState(false);
  const kind: LibItem['kind'] = clip.type === 'component' ? 'component' : 'preset';
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  useEffect(() => {
    setOpen(false);
  }, [clip.id]);
  if (!open) {
    return (
      <button
        type="button"
        className="btn wide"
        onClick={() => {
          setName(clip.type === 'component' ? clip.component?.name ?? '' : clip.type === 'text' ? tx('Стиль текста') : tx('Мой пресет'));
          setAbout('');
          setOpen(true);
        }}
      >
        <BookMarked size={15} /> {kind === 'component' ? tx('Сохранить элемент в библиотеку') : tx('Сохранить оформление как пресет')}
      </button>
    );
  }
  const save = async () => {
    try {
      const saved = await saveLibraryItem({ ...libraryItemFromClips(kind, [clip.id]), name: name.trim() || tx('Без названия'), description: about.trim() });
      if (kind === 'component') {
        getState().commit((d) => {
          const c = d.clips.find((x) => x.id === clip.id);
          if (c?.component) c.component.libId = saved.id;
        });
      }
      getState().toast(tx('Сохранено в библиотеку: «{0}»', saved.name), 'ok');
      setOpen(false);
    } catch (e) {
      fail(e);
    }
  };
  return (
    <form className="save-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <input className="text-input" autoFocus placeholder={tx('Название')} value={name} onChange={(e) => setName(e.target.value)} />
      <input className="text-input" placeholder={tx('Что это и когда применять (увидит AI)')} value={about} onChange={(e) => setAbout(e.target.value)} />
      <div className="save-actions">
        <button type="submit" className="btn primary">{tx('Сохранить')}</button>
        <button type="button" className="btn" onClick={() => setOpen(false)}>{tx('Отмена')}</button>
      </div>
    </form>
  );
}

function Inspector() {
  const project = useStore((s) => s.project);
  const selection = useStore((s) => s.selection);
  // время нужно только для ключей; во время воспроизведения панель не перерисовывается
  const time = useStore((s) => (s.playing ? -1 : s.time));
  const errors = useStore((s) => s.componentErrors);
  const clips = project.clips.filter((c) => selection.includes(c.id));
  const [code, setCode] = useState<string | null>(null);
  const clipId = clips.length === 1 ? clips[0].id : '';
  useEffect(() => setCode(null), [clipId]);

  if (clips.length === 0) {
    return (
      <div className="tab-body">
        <div className="empty">
          <SlidersHorizontal size={26} />
          <p>{tx('Выделите клип на таймлайне или в кадре — здесь появятся его свойства.')}</p>
        </div>
        <Section title={tx('Проект')}>
          <Row label={tx('Фон кадра')}>
            <ColorField value={project.background} onChange={(v) => edit((d) => void (d.background = v))} />
          </Row>
        </Section>
        <FormatBox />
      </div>
    );
  }
  if (clips.length > 1) {
    return (
      <div className="tab-body">
        <div className="empty">
          <p>{tx('Выделено клипов:')} {clips.length}</p>
          <p className="dim">{tx('Пресет из библиотеки наложится на все сразу.')}</p>
          <button type="button" className="btn" onClick={() => deleteSelection(false)}><Trash2 size={15} /> {tx('Удалить')}</button>
        </div>
      </div>
    );
  }

  const c = clips[0];
  const asset = project.assets.find((a) => a.id === c.assetId);
  const lt = Math.min(Math.max(0, (time < 0 ? getState().time : time) - c.start), c.duration);
  const set = (patch: Record<string, unknown>) => {
    try {
      edit((d) => {
        const dc = d.clips.find((x) => x.id === c.id);
        if (dc) assignProps(d, dc, patch);
      });
    } catch (e) {
      fail(e);
    }
  };
  const setTiming = (patch: Record<string, unknown>) => {
    try {
      edit((d) => void updateClip(d, c.id, patch));
    } catch (e) {
      fail(e);
    }
  };
  const animated = (prop: KfProp) => (c.keyframes[prop]?.length ?? 0) > 0;
  const valueOf = (prop: KfProp) => evalKeyframes(c.keyframes[prop], lt, c[prop]);
  /** Если у свойства есть ключи — правка ставит ключ в текущий момент, иначе меняет базовое значение */
  const setAnim = (prop: KfProp, v: number) => {
    if (!animated(prop)) return set({ [prop]: v });
    const frame = 1 / project.fps;
    const rest = c.keyframes[prop]!.filter((k) => Math.abs(k.t - lt) > frame / 2);
    const prev = c.keyframes[prop]!.find((k) => Math.abs(k.t - lt) <= frame / 2);
    set({ keyframes: { [prop]: [...rest, { t: Math.round(lt * 1000) / 1000, v, ease: prev?.ease ?? 'inOut' }] } });
  };
  const addKey = (prop: KfProp) => setAnimKey(prop);
  const setAnimKey = (prop: KfProp) => {
    const frame = 1 / project.fps;
    const list = c.keyframes[prop] ?? [];
    const rest = list.filter((k) => Math.abs(k.t - lt) > frame / 2);
    set({ keyframes: { [prop]: [...rest, { t: Math.round(lt * 1000) / 1000, v: Math.round(valueOf(prop) * 10000) / 10000, ease: 'inOut' }] } });
  };
  const text = c.text;
  const setText = (patch: Partial<TextStyle>) => set({ text: patch });
  const visual = isVisual(c);
  const audible = c.type === 'audio' || (c.type === 'video' && asset?.hasAudio);
  const error = errors[c.id];

  return (
    <div className="tab-body inspector">
      <div className="insp-head">
        <span className={`type-dot ${c.type}`} />
        <b>{c.type === 'text' ? tx('Текст') : c.type === 'component' ? td(c.component?.name) : asset?.name ?? c.type}</b>
        <IconButton title={tx('Удалить клип')} onClick={() => deleteSelection(false)}><Trash2 size={15} /></IconButton>
      </div>

      {text && (
        <Section title={tx('Текст')}>
          <TextField value={text.content} onChange={(v) => setText({ content: v })} multiline rows={3} />
          <Row label={tx('Шрифт')}><Select value={text.font} options={FONTS.map((f) => ({ value: f, label: f }))} onChange={(v) => setText({ font: v })} /></Row>
          <Row label={tx('Размер')}><Slider value={text.size} onChange={(v) => setText({ size: v })} min={10} max={400} step={1} digits={0} /></Row>
          <Row label={tx('Жирность')}><Select value={text.weight} options={[400, 500, 600, 700, 800, 900].map((w) => ({ value: w, label: String(w) }))} onChange={(v) => setText({ weight: v })} /></Row>
          <Row label={tx('Цвет')}><ColorField value={text.color} onChange={(v) => setText({ color: v })} /></Row>
          <Row label={tx('Выравнивание')}>
            <span className="seg">
              <IconButton title={tx('По левому краю')} active={text.align === 'left'} onClick={() => setText({ align: 'left' })}><AlignLeft size={15} /></IconButton>
              <IconButton title={tx('По центру')} active={text.align === 'center'} onClick={() => setText({ align: 'center' })}><AlignCenter size={15} /></IconButton>
              <IconButton title={tx('По правому краю')} active={text.align === 'right'} onClick={() => setText({ align: 'right' })}><AlignRight size={15} /></IconButton>
            </span>
          </Row>
          <Row label={tx('Заглавными')}><Toggle value={text.upper} onChange={(v) => setText({ upper: v })} /></Row>
          <Row label={tx('Курсив')}><Toggle value={text.italic} onChange={(v) => setText({ italic: v })} /></Row>
          <Row label={tx('Обводка')}><ColorField value={text.stroke} onChange={(v) => setText({ stroke: v })} /></Row>
          <Row label={tx('Толщина обводки')}><Slider value={text.strokeWidth} onChange={(v) => setText({ strokeWidth: v })} min={0} max={30} step={0.5} digits={1} /></Row>
          <Row label={tx('Тень')}><Slider value={text.shadowBlur} onChange={(v) => setText({ shadowBlur: v })} min={0} max={80} step={1} digits={0} /></Row>
          <Row label={tx('Плашка')} hint={tx('Цвет фона под текстом; пусто — без плашки')}><ColorField value={text.bg} onChange={(v) => setText({ bg: v })} allowEmpty /></Row>
          {text.bg && <Row label={tx('Поля плашки')}><Slider value={text.bgPad} onChange={(v) => setText({ bgPad: v })} min={0} max={120} step={1} digits={0} /></Row>}
          {text.bg && <Row label={tx('Скругление')}><Slider value={text.bgRadius} onChange={(v) => setText({ bgRadius: v })} min={0} max={120} step={1} digits={0} /></Row>}
          <Row label={tx('Ширина блока')}><Slider value={text.maxWidth} onChange={(v) => setText({ maxWidth: v })} min={0.1} max={1} step={0.01} /></Row>
          <Row label={tx('Межстрочный')}><Slider value={text.lineHeight} onChange={(v) => setText({ lineHeight: v })} min={0.7} max={2.5} step={0.01} /></Row>
          <Row label={tx('Межбуквенный')}><Slider value={text.letterSpacing} onChange={(v) => setText({ letterSpacing: v })} min={-10} max={40} step={0.5} digits={1} /></Row>
        </Section>
      )}

      {c.component && (
        <Section title={tx('Параметры элемента')}>
          {error && <div className="error-box">{tx('Ошибка в коде:')} {error}</div>}
          {c.component.params.length === 0 && <p className="hint">{tx('У этого элемента нет настраиваемых параметров.')}</p>}
          {c.component.params.map((def) => (
            <Row key={def.key} label={td(def.label ?? def.key)}>
              <ParamField def={def} value={c.component!.values[def.key]} onChange={(v) => set({ values: { [def.key]: v } })} />
            </Row>
          ))}
          <details className="code-box" onToggle={(e) => (e.currentTarget.open ? setCode(c.component!.code) : setCode(null))}>
            <summary>{tx('Код элемента')}</summary>
            {code !== null && (
              <>
                <textarea className="text-input mono code" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} rows={14} />
                <button type="button" className="btn" disabled={code === c.component.code} onClick={() => set({ component: { code } })}>{tx('Применить код')}</button>
              </>
            )}
          </details>
        </Section>
      )}

      <Section title={tx('Время')}>
        <Row label={tx('Начало')}><NumberField value={c.start} onChange={(v) => setTiming({ start: v })} min={0} step={0.1} suffix={tx('с')} /></Row>
        <Row label={tx('Длительность')}><NumberField value={c.duration} onChange={(v) => setTiming({ duration: v })} min={0.03} step={0.1} suffix={tx('с')} /></Row>
        {hasMedia(c) && <Row label={tx('Скорость')}><Slider value={c.speed} onChange={(v) => setTiming({ speed: v })} min={0.25} max={4} step={0.05} suffix="×" /></Row>}
      </Section>

      {visual && (
        <Section title={tx('Положение')}>
          <Row label="X"><Slider value={valueOf('x')} onChange={(v) => setAnim('x', v)} min={-0.5} max={1.5} step={0.005} digits={3} /></Row>
          <Row label="Y"><Slider value={valueOf('y')} onChange={(v) => setAnim('y', v)} min={-0.5} max={1.5} step={0.005} digits={3} /></Row>
          <Row label={tx('Масштаб')}><Slider value={valueOf('scale')} onChange={(v) => setAnim('scale', v)} min={0.05} max={4} step={0.01} /></Row>
          <Row label={tx('Поворот')}><Slider value={valueOf('rotation')} onChange={(v) => setAnim('rotation', v)} min={-180} max={180} step={1} digits={0} suffix="°" /></Row>
          <Row label={tx('Непрозрачность')}><Slider value={valueOf('opacity')} onChange={(v) => setAnim('opacity', v)} min={0} max={1} step={0.01} /></Row>
          {(c.type === 'video' || c.type === 'image') && (
            <Row label={tx('Вписать')}>
              <Select value={c.fit} options={[{ value: 'contain', label: tx('Целиком') }, { value: 'cover', label: tx('Заполнить кадр') }]} onChange={(v) => set({ fit: v })} />
            </Row>
          )}
          <Row label={tx('Отразить')}>
            <span className="seg">
              <button type="button" className={`chip${c.flipH ? ' on' : ''}`} onClick={() => set({ flipH: !c.flipH })}>↔</button>
              <button type="button" className={`chip${c.flipV ? ' on' : ''}`} onClick={() => set({ flipV: !c.flipV })}>↕</button>
            </span>
          </Row>
          {(c.type === 'video' || c.type === 'image') && <ReframeButton clip={c} />}
          <Row label={tx('Наложение')}><Select value={c.blend} options={BLEND_MODES.map((b) => ({ value: b, label: b }))} onChange={(v) => set({ blend: v })} /></Row>
        </Section>
      )}

      {audible && (
        <Section title={tx('Звук')}>
          <Row label={tx('Громкость')}><Slider value={c.volume} onChange={(v) => set({ volume: v })} min={0} max={2} step={0.01} /></Row>
          <Row label={tx('Без звука')}><Toggle value={c.muted} onChange={(v) => set({ muted: v })} /></Row>
          <Row label={tx('Нарастание')}><NumberField value={c.fadeIn} onChange={(v) => set({ fadeIn: v })} min={0} step={0.1} suffix={tx('с')} /></Row>
          <Row label={tx('Затухание')}><NumberField value={c.fadeOut} onChange={(v) => set({ fadeOut: v })} min={0} step={0.1} suffix={tx('с')} /></Row>
          <AudioTools clip={c} />
        </Section>
      )}

      {visual && (
        <Section title={tx('Появление и уход')}>
          <Row label={tx('Появление')}>
            <span className="pair">
              <Select value={c.animIn.type} options={ANIM_TYPES.filter((t) => t !== 'typewriter' || c.type === 'text').map((t) => ({ value: t, label: ANIM_LABEL[t] }))} onChange={(v) => set({ animIn: { type: v } })} />
              <NumberField value={c.animIn.duration} onChange={(v) => set({ animIn: { duration: v } })} min={0} step={0.05} suffix={tx('с')} width={64} />
            </span>
          </Row>
          <Row label={tx('Уход')}>
            <span className="pair">
              <Select value={c.animOut.type} options={ANIM_TYPES.filter((t) => t !== 'typewriter').map((t) => ({ value: t, label: ANIM_LABEL[t] }))} onChange={(v) => set({ animOut: { type: v } })} />
              <NumberField value={c.animOut.duration} onChange={(v) => set({ animOut: { duration: v } })} min={0} step={0.05} suffix={tx('с')} width={64} />
            </span>
          </Row>
        </Section>
      )}

      {visual && (
        <Section title={tx('Анимация по ключам')} defaultOpen={Object.keys(c.keyframes).length > 0}>
          <p className="hint">{tx('Ключ запоминает значение в момент плейхеда. Между ключами значение меняется плавно.')}</p>
          {KF_PROPS.filter((x) => x !== 'volume').map((prop) => (
            <div key={prop} className="kf-row">
              <span>{KF_LABEL[prop]}</span>
              <i>{animated(prop) ? tx('{0} кл.', c.keyframes[prop]!.length) : ''}</i>
              <IconButton title={tx('Поставить ключ на плейхеде')} onClick={() => addKey(prop)}><Diamond size={13} /></IconButton>
              <IconButton title={tx('Убрать анимацию свойства')} disabled={!animated(prop)} onClick={() => set({ keyframes: { [prop]: null } })}><Trash2 size={13} /></IconButton>
            </div>
          ))}
        </Section>
      )}

      {visual && (
        <Section
          title={tx('Цвет и эффекты')}
          defaultOpen={false}
          action={<button type="button" className="link-btn" onClick={() => set({ filters: { ...DEFAULT_FILTERS } })}>{tx('сбросить')}</button>}
        >
          {FILTER_ROWS.map((f) => (
            <Row key={f.key} label={f.label}>
              <Slider value={c.filters[f.key]} onChange={(v) => set({ filters: { [f.key]: v } })} min={f.min} max={f.max} step={f.step} digits={f.step >= 1 ? 0 : 2} />
            </Row>
          ))}
        </Section>
      )}

      {visual && (
        <Section title={tx('Эффекты')} defaultOpen={Boolean(c.effects?.length)}>
          {!c.effects?.length && <p className="hint">{tx('Эффекты пишет AI («сделай глитч на этом клипе») или они берутся из библиотеки: вкладка «Библиотека» → «Эффекты».')}</p>}
          {error && c.effects?.length ? <div className="error-box">{tx('Эффект не сработал:')} {error}</div> : null}
          {(c.effects ?? []).map((fx, i) => (
            <div key={i} className="fx-card">
              <div className="fx-head">
                <Wand2 size={13} />
                <b>{td(fx.name)}</b>
                <IconButton
                  title={tx('Сохранить эффект в библиотеку')}
                  onClick={() => void saveLibraryItem({ ...libraryItemFromClips('effect', [c.id], i), name: fx.name, description: '' }).then((s) => getState().toast(tx('Эффект «{0}» сохранён в библиотеку', s.name), 'ok')).catch(fail)}
                >
                  <BookMarked size={13} />
                </IconButton>
                <IconButton title={tx('Убрать эффект')} onClick={() => set({ effects: (c.effects ?? []).filter((_, j) => j !== i) })}><Trash2 size={13} /></IconButton>
              </div>
              {fx.params.map((def) => (
                <Row key={def.key} label={td(def.label ?? def.key)}>
                  <ParamField
                    def={def}
                    value={fx.values[def.key]}
                    onChange={(v) => set({ effects: (c.effects ?? []).map((e, j) => (j === i ? { ...e, values: { ...e.values, [def.key]: v } } : e)) })}
                  />
                </Row>
              ))}
            </div>
          ))}
        </Section>
      )}

      {(c.type === 'video' || c.type === 'image') && (
        <Section title={tx('Обрезка кадра')} defaultOpen={false}>
          {(['l', 't', 'r', 'b'] as const).map((side) => (
            <Row key={side} label={{ l: tx('Слева'), t: tx('Сверху'), r: tx('Справа'), b: tx('Снизу') }[side]}>
              <Slider value={c.crop[side]} onChange={(v) => set({ crop: { [side]: v } })} min={0} max={0.9} step={0.005} digits={3} />
            </Row>
          ))}
        </Section>
      )}

      {visual && <TransitionBox clip={c} />}
      {c.type === 'video' && <VideoTools clip={c} hasAudio={Boolean(asset?.hasAudio)} />}

      <SaveToLibrary clip={c} />
    </div>
  );
}

// ---------- панель ----------

const TABS: { id: LeftTab; label: string; icon: typeof Film }[] = [
  { id: 'media', label: tx('Медиа'), icon: Film },
  { id: 'text', label: tx('Текст'), icon: Type },
  { id: 'library', label: tx('Библиотека'), icon: Sparkles },
  { id: 'props', label: tx('Свойства'), icon: SlidersHorizontal },
];

export function LeftPanel() {
  const tab = useStore((s) => s.leftTab);
  return (
    <aside className="left">
      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab${tab === t.id ? ' on' : ''}`} onClick={() => useStore.setState({ leftTab: t.id })}>
            <t.icon size={15} />
            {t.label}
          </button>
        ))}
        <PopOutButton id="left" />
      </nav>
      {tab === 'media' && <MediaTab />}
      {tab === 'text' && <TextTab />}
      {tab === 'library' && <LibraryTab />}
      {tab === 'props' && <Inspector />}
    </aside>
  );
}
