import { useEffect, useRef, useState } from 'react';
import { CircleCheck, Download, FolderOpen, LoaderCircle, Mic, MonitorUp, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { getState, useStore } from '../state/store';
import { api } from '../api';
import { createProject, deleteProject, flushSave, openProject, refreshProjects, saveSettings, speakText } from '../actions';
import { projectDuration, snapFrame } from '../state/ops';
import { runExport, type ExportProgress, type ExportResult } from '../engine/exporter';
import { listSources, performCapture, type CaptureSource } from '../capture';
import { describeStyle, loadStyle, saveStyle } from '../features2';
import { Modal, Select, Slider, Toggle, formatDuration } from './kit';
import { locale, td, tx } from '../i18n';
import { usePrefs } from '../prefs';
import { SettingsDialog } from './Settings';
import { ProjectSettingsDialog } from './ProjectSettings';

// ---------- экспорт ----------

/** Готовые настройки под площадки */
const EXPORT_PRESETS: { id: string; label: string; w?: number; h?: number }[] = [
  { id: 'project', label: tx('Как в проекте') },
  { id: 'vertical', label: 'TikTok, Reels, Shorts — 1080×1920' },
  { id: 'youtube', label: 'YouTube — 1920×1080' },
  { id: 'youtube4k', label: 'YouTube 4K — 3840×2160' },
  { id: 'square', label: tx('Квадрат — 1080×1080') },
].map((x) => {
  const m = /(\d+)×(\d+)/.exec(x.label);
  return m ? { ...x, w: Number(m[1]), h: Number(m[2]) } : x;
});

function ExportDialog() {
  const project = useStore((s) => s.project);
  const [scale, setScale] = useState(1);
  const [preset, setPreset] = useState('project');
  const [quality, setQuality] = useState<'high' | 'normal' | 'draft'>(() => usePrefs.getState().exportQuality);
  const [gpu, setGpu] = useState(() => usePrefs.getState().exportGpu);
  const [encoder, setEncoder] = useState('');
  const [name, setName] = useState(project.name);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  const duration = projectDuration(project);
  const close = () => {
    abort.current?.abort();
    useStore.setState({ dialog: null });
  };

  useEffect(() => {
    void api<{ encoder: string }>('/api/export/encoder').then((r) => setEncoder(r.encoder)).catch(() => {});
    return () => abort.current?.abort();
  }, []);

  const start = async () => {
    setError('');
    setResult(null);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      await flushSave();
      const r = await runExport({ scale, quality, gpu, name: name.trim() || 'video' }, setProgress, ctl.signal);
      setResult(r);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    } finally {
      setProgress(null);
      abort.current = null;
    }
  };

  const w = Math.round((project.width * scale) / 2) * 2, h = Math.round((project.height * scale) / 2) * 2;
  const target = EXPORT_PRESETS.find((x) => x.id === preset);
  const mismatch = Boolean(target?.w) && Math.abs(project.width / project.height - target!.w! / target!.h!) >= 0.01;
  const pct = progress ? Math.round((progress.frame / progress.total) * 100) : 0;
  const eta = progress && progress.speed > 0 ? (progress.total - progress.frame) / progress.speed : 0;

  return (
    <Modal title={tx('Экспорт видео')} onClose={progress ? undefined : close}>
      {result ? (
        <div className="export-done">
          <CircleCheck size={34} />
          <h3>{tx('Готово за')} {formatDuration(result.seconds)}</h3>
          <p className="path">{result.file}</p>
          {result.warnings.length > 0 && <div className="error-box">{tx('При рендере были проблемы:')} {result.warnings.join('; ')}</div>}
          <div className="modal-actions">
            <button type="button" className="btn primary" onClick={() => void api('/api/reveal', { body: { file: result.file } })}><FolderOpen size={15} /> {tx('Показать в папке')}</button>
            <a className="btn" href={result.url} download={result.name}><Download size={15} /> {tx('Скачать')}</a>
            <button type="button" className="btn" onClick={close}>{tx('Закрыть')}</button>
          </div>
        </div>
      ) : progress ? (
        <div className="export-progress">
          <h3>{progress.phase === 'prepare' ? tx('Готовлю исходники к рендеру…') : progress.phase === 'audio' ? tx('Свожу звук…') : progress.phase === 'finish' ? tx('Дописываю файл…') : tx('Рендер: {0}%', pct)}</h3>
          <div className="bar"><i style={{ width: `${progress.phase === 'prepare' ? 1 : progress.phase === 'audio' ? 3 : pct}%` }} /></div>
          <p className="dim">
            {progress.phase === 'video' && <>{tx('Кадр')} {progress.frame} {tx('из')} {progress.total} · {progress.speed.toFixed(1)} {tx('к/с')}{eta > 1 ? tx(' · осталось ~{0}', formatDuration(eta)) : ''}</>}
          </p>
          <p className="dim">{tx('Окно редактора лучше не сворачивать: браузер замедляет фоновые вкладки.')}</p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={() => abort.current?.abort()}>{tx('Отменить')}</button>
          </div>
        </div>
      ) : (
        <div className="form">
          {error && <div className="error-box"><TriangleAlert size={14} /> {error}</div>}
          <label className="field">
            <span>{tx('Название файла')}</span>
            <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>{tx('Куда публикуем')}</span>
            <Select
              value={preset}
              options={EXPORT_PRESETS.map((x) => ({ value: x.id, label: x.label }))}
              onChange={(id) => {
                setPreset(id);
                const t = EXPORT_PRESETS.find((x) => x.id === id);
                if (t?.w && Math.abs(project.width / project.height - t.w / t.h!) < 0.01) {
                  setScale(t.w / project.width);
                  setQuality('high');
                }
              }}
            />
          </label>
          {mismatch && target && (
            <div className="error-box">
              <span>{tx('Проект сейчас')} {project.width}×{project.height}{tx(', а для этой площадки нужен кадр')} {target.w}×{target.h}.</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  getState().commit((d) => {
                    d.width = target.w!;
                    d.height = target.h!;
                  });
                  setScale(1);
                  setQuality('high');
                }}
              >
                {tx('Переключить проект')}
              </button>
            </div>
          )}
          <label className="field">
            <span>{tx('Размер кадра')}</span>
            <Select
              value={scale}
              options={[
                { value: 1, label: tx('Как в проекте — {0}×{1}', project.width, project.height) },
                { value: 0.75, label: '75%' },
                { value: 0.5, label: tx('50% — быстро, для черновика') },
                ...([1, 0.75, 0.5].includes(scale) ? [] : [{ value: scale, label: `${w}×${h}` }]),
              ]}
              onChange={setScale}
            />
          </label>
          <label className="field">
            <span>{tx('Качество')}</span>
            <Select value={quality} options={[{ value: 'high', label: tx('Высокое — для публикации') }, { value: 'normal', label: tx('Обычное') }, { value: 'draft', label: tx('Черновик — маленький файл') }]} onChange={setQuality} />
          </label>
          <div className="field inline">
            <span>{tx('Кодировать на видеокарте')}{encoder && encoder !== 'libx264' ? ` (${encoder.replace('h264_', '')})` : encoder === 'libx264' ? tx(' — недоступно') : ''}</span>
            <Toggle value={gpu && encoder !== 'libx264'} onChange={setGpu} />
          </div>
          <p className="dim">{w}×{h}, {project.fps} {tx('к/с,')} {formatDuration(duration)} {tx('· MP4 (H.264 + AAC). Файл сохранится в папку проекта.')}</p>
          <div className="modal-actions">
            <button type="button" className="btn primary" disabled={duration <= 0} onClick={() => void start()}><Download size={15} /> {tx('Экспортировать')}</button>
            <button type="button" className="btn" onClick={close}>{tx('Отмена')}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------- проекты ----------

const FORMATS = [
  { label: tx('Вертикальное 9:16'), w: 1080, h: 1920 },
  { label: tx('Горизонтальное 16:9'), w: 1920, h: 1080 },
  { label: tx('Квадрат 1:1'), w: 1080, h: 1080 },
  { label: tx('Портрет 4:5'), w: 1080, h: 1350 },
];

function ProjectsDialog() {
  const projects = useStore((s) => s.projects);
  const currentId = useStore((s) => s.project.id);
  const [name, setName] = useState('');
  const [format, setFormat] = useState(0);
  const close = () => useStore.setState({ dialog: null });
  useEffect(() => {
    void flushSave().then(refreshProjects);
  }, []);
  return (
    <Modal title={tx('Проекты')} onClose={close} width={540}>
      <form
        className="new-project"
        onSubmit={async (e) => {
          e.preventDefault();
          await createProject({ name: name.trim() || tx('Новый проект'), width: FORMATS[format].w, height: FORMATS[format].h });
          close();
        }}
      >
        <input className="text-input" placeholder={tx('Название нового проекта')} value={name} onChange={(e) => setName(e.target.value)} />
        <Select value={format} options={FORMATS.map((f, i) => ({ value: i, label: f.label }))} onChange={setFormat} />
        <button type="submit" className="btn primary"><Plus size={15} /> {tx('Создать')}</button>
      </form>
      <div className="project-list">
        {projects.map((p) => (
          <div key={p.id} className={`project-row${p.id === currentId ? ' current' : ''}`}>
            <button type="button" className="project-open" onClick={async () => { await openProject(p.id); close(); }}>
              <b>{p.name}</b>
              <small>{p.width}×{p.height} · {formatDuration(p.duration)} · {p.clips} {tx('клип. ·')} {new Date(p.updatedAt).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>
            </button>
            <button
              type="button"
              className="icon-btn"
              title={tx('Удалить проект')}
              aria-label={tx('Удалить проект')}
              onClick={() => {
                if (window.confirm(tx('Удалить проект «{0}» вместе с его файлами? Это нельзя отменить.', p.name))) void deleteProject(p.id);
              }}
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ---------- запись экрана ----------

function CaptureDialog() {
  const req = useStore((s) => s.capture)!;
  const [sources, setSources] = useState<CaptureSource[]>([]);
  const [sourceId, setSourceId] = useState(req.sourceId ?? '');
  const [duration, setDuration] = useState(req.duration);
  const [mode, setMode] = useState(req.mode);
  const [left, setLeft] = useState<number | null>(null);
  const [error, setError] = useState('');
  const stop = useRef<AbortController | null>(null);
  const desktop = Boolean(window.rikiddo);

  useEffect(() => {
    void listSources().then((list) => {
      setSources(list);
      if (!req.sourceId && list.length) setSourceId(list.find((s) => s.kind === 'screen')?.id ?? list[0].id);
    });
  }, []);

  const begin = async () => {
    setError('');
    const ctl = new AbortController();
    stop.current = ctl;
    try {
      setLeft(mode === 'image' ? 0 : duration);
      const result = await performCapture({ mode, sourceId: sourceId || undefined, duration }, setLeft, ctl.signal);
      req.resolve(result);
    } catch (e) {
      setLeft(null);
      const msg = (e as Error).name === 'NotAllowedError' ? tx('Запись не разрешена или окно не выбрано.') : (e as Error).message;
      setError(msg);
    }
  };

  const sourceName = sources.find((s) => s.id === sourceId)?.name ?? req.sourceName;
  const recording = left !== null;

  return (
    <Modal title={mode === 'audio' ? tx('Запись с микрофона') : req.by === 'ai' ? tx('AI просит записать экран') : tx('Запись экрана')} onClose={recording ? undefined : () => req.resolve(null)}>
      {recording ? (
        <div className="export-progress">
          <h3><span className="rec-dot" /> {mode === 'image' ? tx('Делаю снимок…') : tx('{0}… {1} с', mode === 'audio' ? tx('Идёт запись голоса') : tx('Идёт запись'), Math.ceil(left))}</h3>
          {mode !== 'image' && <div className="bar"><i style={{ width: `${100 - (left / duration) * 100}%` }} /></div>}
          <div className="modal-actions">
            {mode !== 'image' && <button type="button" className="btn primary" onClick={() => stop.current?.abort()}>{tx('Остановить и сохранить')}</button>}
          </div>
        </div>
      ) : (
        <div className="form">
          {req.by === 'ai' && (
            <p>
              {tx('AI хочет')} {mode === 'video' ? tx('записать {0} с видео', duration) : tx('сделать снимок')} {sourceName ? <>— <b>{sourceName}</b></> : tx('экрана')}{tx('. Запись попадёт в медиа проекта, и AI сможет её посмотреть.')}
            </p>
          )}
          {error && <div className="error-box"><TriangleAlert size={14} /> {error}</div>}
          {mode === 'audio' ? (
            <p className="dim">{tx('Запись пойдёт с микрофона по умолчанию. Система может спросить разрешение на доступ к нему.')}</p>
          ) : desktop && sources.length > 0 ? (
            <label className="field">
              <span>{tx('Что записывать')}</span>
              <Select value={sourceId} options={sources.map((s) => ({ value: s.id, label: `${s.kind === 'screen' ? tx('Экран') : tx('Окно')}: ${s.name}` }))} onChange={setSourceId} />
            </label>
          ) : (
            <p className="dim">{tx('Окно или экран выберете в системном диалоге после нажатия кнопки.')}</p>
          )}
          {req.by === 'user' && (
            <>
              <label className="field">
                <span>{tx('Режим')}</span>
                <Select value={mode} options={[{ value: 'video' as const, label: tx('Видео с экрана') }, { value: 'image' as const, label: tx('Снимок экрана') }, { value: 'audio' as const, label: tx('Голос с микрофона') }]} onChange={setMode} />
              </label>
              {mode !== 'image' && (
                <label className="field">
                  <span>{tx('Длительность, не дольше')}</span>
                  <Select value={duration} options={[10, 30, 60, 120, 300].map((d) => ({ value: d, label: tx('{0} с', d) }))} onChange={setDuration} />
                </label>
              )}
            </>
          )}
          <div className="modal-actions">
            <button type="button" className="btn primary" onClick={() => void begin()}><MonitorUp size={15} /> {req.by === 'ai' ? tx('Разрешить') : tx('Начать')}</button>
            <button type="button" className="btn" onClick={() => req.resolve(null)}>{req.by === 'ai' ? tx('Отклонить') : tx('Отмена')}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------- озвучка ----------

interface VoiceInfo { id: string; engine: 'piper' | 'openai' | 'elevenlabs'; title: string; lang: string; about: string; installed: boolean; mb?: number }
interface VoiceData { voices: VoiceInfo[]; engines: { piper: boolean; openai: boolean; elevenlabs: boolean }; defaultVoice: string }
const ENGINE_TITLE = { piper: tx('Встроенные — бесплатно, без интернета'), openai: tx('OpenAI — по вашему ключу'), elevenlabs: tx('ElevenLabs — по вашему ключу') };

function VoiceDialog() {
  const [data, setData] = useState<VoiceData | null>(null);
  const [text, setText] = useState(() => {
    const st = getState();
    const c = st.selection.length === 1 ? st.project.clips.find((x) => x.id === st.selection[0]) : undefined;
    return c?.text?.content ?? '';
  });
  const [voice, setVoice] = useState('');
  const [speed, setSpeed] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [elevenKey, setElevenKey] = useState('');
  const close = () => useStore.setState({ dialog: null });
  const load = () =>
    api<VoiceData>('/api/tts/voices')
      .then((d) => {
        setData(d);
        setVoice((v) => (v && d.voices.some((x) => x.id === v) ? v : d.voices.some((x) => x.id === d.defaultVoice) ? d.defaultVoice : d.voices[0]?.id ?? ''));
      })
      .catch((e) => setError((e as Error).message));
  useEffect(() => {
    void load();
  }, []);

  const current = data?.voices.find((v) => v.id === voice);
  const needMb = current && current.engine === 'piper' ? (data?.engines.piper ? 0 : 22) + (current.installed ? 0 : current.mb ?? 0) : 0;

  const submit = async () => {
    setError('');
    setBusy(true);
    try {
      const st = getState();
      await speakText({ text, voice, speed, start: snapFrame(st.project, st.time), allowDownload: true });
      saveSettings({ ttsVoice: voice });
      st.toast(tx('Озвучка добавлена на таймлайн'), 'ok');
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveKeys = async () => {
    const body: Record<string, string> = {};
    if (openaiKey.trim()) body.openaiApiKey = openaiKey.trim();
    if (elevenKey.trim()) body.elevenlabsApiKey = elevenKey.trim();
    if (!Object.keys(body).length) return;
    await api('/api/settings', { body });
    setOpenaiKey('');
    setElevenKey('');
    await load();
  };

  return (
    <Modal title={tx('Озвучка текста')} onClose={busy ? undefined : close} width={520}>
      <div className="form">
        {error && <div className="error-box"><TriangleAlert size={14} /> {error}</div>}
        <label className="field">
          <span>{tx('Текст')}</span>
          <textarea className="text-input" rows={5} value={text} placeholder={tx('Что нужно произнести')} onChange={(e) => setText(e.target.value)} />
        </label>
        <label className="field">
          <span>{tx('Голос')}</span>
          <select className="select" value={voice} onChange={(e) => setVoice(e.target.value)}>
            {(['piper', 'openai', 'elevenlabs'] as const).map((engine) => {
              const list = data?.voices.filter((v) => v.engine === engine) ?? [];
              if (!list.length) return null;
              return (
                <optgroup key={engine} label={ENGINE_TITLE[engine]}>
                  {list.map((v) => (
                    <option key={v.id} value={v.id}>
                      {td(v.title)}{v.about ? ` — ${td(v.about)}` : ''}{v.engine === 'piper' && !v.installed ? tx(' · скачается {0} МБ', v.mb) : ''}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        </label>
        <label className="field">
          <span>{tx('Темп речи')}</span>
          <Slider value={speed} onChange={setSpeed} min={0.6} max={1.6} step={0.05} suffix="×" />
        </label>
        {needMb > 0 && <p className="dim">{tx('При первом использовании скачается')} {needMb} {tx('МБ (движок и голос) — один раз, дальше работает без интернета.')}</p>}
        <details className="code-box">
          <summary>{tx('Облачные голоса по своему ключу (OpenAI, ElevenLabs)')}</summary>
          <p className="dim">{tx('Ключи хранятся только на этом компьютере.')} {data?.engines.openai ? tx('Ключ OpenAI задан. ') : ''}{data?.engines.elevenlabs ? tx('Ключ ElevenLabs задан.') : ''}</p>
          <input className="text-input" type="password" autoComplete="off" placeholder={tx('Ключ OpenAI (sk-…)')} value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} />
          <input className="text-input" type="password" autoComplete="off" placeholder={tx('Ключ ElevenLabs')} value={elevenKey} onChange={(e) => setElevenKey(e.target.value)} />
          <button type="button" className="btn" disabled={!openaiKey.trim() && !elevenKey.trim()} onClick={() => void saveKeys()}>{tx('Сохранить ключи')}</button>
        </details>
        <div className="modal-actions">
          <button type="button" className="btn primary" disabled={busy || !text.trim() || !voice} onClick={() => void submit()}>
            {busy ? <><LoaderCircle size={15} className="spin" /> {needMb > 0 ? tx('Скачиваю голос и озвучиваю…') : tx('Озвучиваю…')}</> : <><Mic size={15} /> {tx('Озвучить и поставить на плейхед')}</>}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={close}>{tx('Отмена')}</button>
        </div>
      </div>
    </Modal>
  );
}

// ---------- память о стиле ----------

function StyleDialog() {
  const [notes, setNotes] = useState<string | null>(null);
  const close = () => useStore.setState({ dialog: null });
  useEffect(() => {
    loadStyle().then(setNotes).catch(() => setNotes(''));
  }, []);
  const save = async () => {
    try {
      await saveStyle(notes ?? '');
      getState().toast(tx('Стиль сохранён: AI будет учитывать его во всех проектах'), 'ok');
      close();
    } catch (e) {
      getState().toast((e as Error).message, 'error');
    }
  };
  return (
    <Modal title={tx('Мой стиль')} onClose={close} width={540}>
      <p className="hint">{tx('Заметки о вашем вкусе: шрифты, цвета, оформление субтитров, темп склеек. AI читает их в каждом проекте и сам дополняет, когда вы его поправляете («шрифт не тот», «слишком быстро»).')}</p>
      <textarea
        className="text-input style-notes"
        rows={11}
        spellCheck={false}
        disabled={notes === null}
        value={notes ?? ''}
        placeholder={tx('Например: субтитры жёлтым Impact с чёрной обводкой, по два слова; склейки каждые 2–3 секунды; без тряски кадра.')}
        onChange={(e) => setNotes(e.target.value)}
      />
      <div className="save-actions style-actions">
        <button type="button" className="btn" title={tx('Дописать сюда оформление открытого проекта')} onClick={() => setNotes([notes?.trim(), describeStyle(getState().project)].filter(Boolean).join('\n'))}>{tx('Взять из этого проекта')}</button>
        <span className="topbar-spacer" />
        <button type="button" className="btn" onClick={close}>{tx('Отмена')}</button>
        <button type="button" className="btn primary" disabled={notes === null} onClick={() => void save()}>{tx('Сохранить')}</button>
      </div>
    </Modal>
  );
}

export function Dialogs() {
  const dialog = useStore((s) => s.dialog);
  const capture = useStore((s) => s.capture);
  return (
    <>
      {dialog === 'export' && <ExportDialog />}
      {dialog === 'projects' && <ProjectsDialog />}
      {dialog === 'voice' && <VoiceDialog />}
      {dialog === 'style' && <StyleDialog />}
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'project' && <ProjectSettingsDialog />}
      {capture && <CaptureDialog />}
    </>
  );
}

export function Splash() {
  return (
    <div className="splash">
      <LoaderCircle size={26} className="spin" />
      <span>{tx('RikiddoFrame запускается…')}</span>
    </div>
  );
}

