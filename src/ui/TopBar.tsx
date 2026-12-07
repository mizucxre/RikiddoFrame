import { Check, Download, FolderKanban, LoaderCircle } from 'lucide-react';
import { useStore } from '../state/store';
import { Select, edit, gesture } from './kit';
import { PanelToggles } from './Dock';
import { LANGS, lang, setLang, tx, type Lang } from '../i18n';
import { flushSave, saveSettings } from '../actions';

const FORMATS = [
  { label: tx('9:16 — вертикальное'), w: 1080, h: 1920 },
  { label: tx('16:9 — горизонтальное'), w: 1920, h: 1080 },
  { label: tx('1:1 — квадрат'), w: 1080, h: 1080 },
  { label: tx('4:5 — портрет'), w: 1080, h: 1350 },
  { label: '16:9 — 4K', w: 3840, h: 2160 },
];

export function TopBar() {
  const name = useStore((s) => s.project.name);
  const w = useStore((s) => s.project.width);
  const h = useStore((s) => s.project.height);
  const fps = useStore((s) => s.project.fps);
  const saved = useStore((s) => s.revision === s.savedRevision);
  const key = `${w}x${h}`;
  const formats = FORMATS.some((f) => `${f.w}x${f.h}` === key) ? FORMATS : [{ label: `${w}×${h}`, w, h }, ...FORMATS];
  const fpsList = [24, 25, 30, 50, 60].includes(fps) ? [24, 25, 30, 50, 60] : [fps, 24, 25, 30, 50, 60];

  return (
    <header className="topbar">
      <div className="brand" aria-label="RikiddoFrame">
        <span className="brand-mark" />
        <span><b>Rikiddo</b>Frame</span>
      </div>
      <button type="button" className="btn ghost" onClick={() => useStore.setState({ dialog: 'projects' })} title={tx('Открыть или создать проект')}>
        <FolderKanban size={15} /> {tx('Проекты')}
      </button>
      <input
        className="project-name"
        value={name}
        aria-label={tx('Название проекта')}
        spellCheck={false}
        onFocus={gesture.start}
        onBlur={gesture.end}
        onChange={(e) => edit((d) => void (d.name = e.target.value))}
      />
      <span className={`save-state${saved ? ' ok' : ''}`} title={saved ? tx('Все изменения сохранены') : tx('Сохраняю…')}>
        {saved ? <Check size={13} /> : <LoaderCircle size={13} className="spin" />}
        {saved ? tx('Сохранено') : tx('Сохраняю')}
      </span>
      <div className="topbar-spacer" />
      <PanelToggles />
      <Select
        title={tx('Формат кадра')}
        value={key}
        options={formats.map((f) => ({ value: `${f.w}x${f.h}`, label: f.label }))}
        onChange={(v) => {
          const f = formats.find((x) => `${x.w}x${x.h}` === v);
          if (f) edit((d) => { d.width = f.w; d.height = f.h; });
        }}
      />
      <Select title={tx('Кадров в секунду')} value={fps} options={fpsList.map((f) => ({ value: f, label: tx('{0} к/с', f) }))} onChange={(v) => edit((d) => void (d.fps = v))} />
      <Select
        title={tx('Язык интерфейса')}
        value={lang}
        options={LANGS.map((l) => ({ value: l.id, label: l.title }))}
        onChange={(v) => {
          // язык запоминается и на сервере; интерфейс перезагружается уже на новом языке
          saveSettings({ lang: v });
          void flushSave().finally(() => setLang(v as Lang));
        }}
      />
      <button type="button" className="btn primary" onClick={() => useStore.setState({ dialog: 'export' })}>
        <Download size={15} /> {tx('Экспорт')}
      </button>
    </header>
  );
}
