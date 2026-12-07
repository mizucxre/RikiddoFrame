// Параметры проекта: название, формат кадра, частота кадров, фон. Быстрый выбор формата — под превью.
import { useState } from 'react';
import { useStore } from '../state/store';
import { ColorField, Modal, NumberField, Select, edit, formatDuration } from './kit';
import { projectDuration } from '../state/ops';
import { tx } from '../i18n';

export const FORMATS = [
  { label: tx('9:16 — вертикальное'), w: 1080, h: 1920 },
  { label: tx('16:9 — горизонтальное'), w: 1920, h: 1080 },
  { label: tx('1:1 — квадрат'), w: 1080, h: 1080 },
  { label: tx('4:5 — портрет'), w: 1080, h: 1350 },
  { label: '16:9 — 4K', w: 3840, h: 2160 },
];
const FPS = [24, 25, 30, 50, 60];

function formatOptions(w: number, h: number) {
  const key = `${w}x${h}`;
  const list = FORMATS.some((f) => `${f.w}x${f.h}` === key) ? FORMATS : [{ label: `${w}×${h}`, w, h }, ...FORMATS];
  return { key, list };
}

/** Формат кадра и частота кадров — компактно, в строке под превью */
export function FormatPicker() {
  const w = useStore((s) => s.project.width);
  const h = useStore((s) => s.project.height);
  const fps = useStore((s) => s.project.fps);
  const { key, list } = formatOptions(w, h);
  const fpsList = FPS.includes(fps) ? FPS : [fps, ...FPS];
  return (
    <span className="format-picker">
      <Select
        title={tx('Формат кадра: {0}×{1}', w, h)}
        value={key}
        options={list.map((f) => ({ value: `${f.w}x${f.h}`, label: f.label }))}
        onChange={(v) => {
          const f = list.find((x) => `${x.w}x${x.h}` === v);
          if (f) edit((d) => { d.width = f.w; d.height = f.h; });
        }}
      />
      <Select title={tx('Кадров в секунду')} value={fps} options={fpsList.map((f) => ({ value: f, label: tx('{0} к/с', f) }))} onChange={(v) => edit((d) => void (d.fps = v))} />
    </span>
  );
}

export function ProjectSettingsDialog() {
  const p = useStore((s) => s.project);
  const close = () => useStore.setState({ dialog: null });
  const { key, list } = formatOptions(p.width, p.height);
  const [custom, setCustom] = useState(false);
  const fpsList = FPS.includes(p.fps) ? FPS : [p.fps, ...FPS];
  const even = (v: number) => Math.max(16, Math.round(v / 2) * 2);
  return (
    <Modal title={tx('Параметры проекта')} onClose={close} width={480}>
      <div className="form">
        <label className="field">
          <span>{tx('Название проекта')}</span>
          <input className="text-input" value={p.name} onChange={(e) => edit((d) => void (d.name = e.target.value))} />
        </label>
        <label className="field">
          <span>{tx('Формат кадра')}</span>
          <Select
            value={custom ? 'custom' : key}
            options={[...list.map((f) => ({ value: `${f.w}x${f.h}`, label: f.label })), { value: 'custom', label: tx('Свой размер…') }]}
            onChange={(v) => {
              if (v === 'custom') return setCustom(true);
              setCustom(false);
              const f = list.find((x) => `${x.w}x${x.h}` === v);
              if (f) edit((d) => { d.width = f.w; d.height = f.h; });
            }}
          />
        </label>
        {custom && (
          <div className="field">
            <span>{tx('Ширина × высота, пикселей')}</span>
            <div className="pair">
              <NumberField value={p.width} min={16} max={7680} step={2} width={110} onChange={(v) => edit((d) => void (d.width = even(v)))} />
              <NumberField value={p.height} min={16} max={7680} step={2} width={110} onChange={(v) => edit((d) => void (d.height = even(v)))} />
            </div>
          </div>
        )}
        <label className="field">
          <span>{tx('Кадров в секунду')}</span>
          <Select value={p.fps} options={fpsList.map((f) => ({ value: f, label: tx('{0} к/с', f) }))} onChange={(v) => edit((d) => void (d.fps = v))} />
        </label>
        <div className="field">
          <span>{tx('Фон кадра')}</span>
          <ColorField value={p.background} onChange={(v) => edit((d) => void (d.background = v || '#000000'))} />
        </div>
        <p className="dim">
          {p.width}×{p.height} · {tx('{0} к/с', p.fps)} · {formatDuration(projectDuration(p))} · {tx('Клипов: {0}', p.clips.length)}
        </p>
        <div className="modal-actions">
          <button type="button" className="btn primary" onClick={close}>{tx('Готово')}</button>
        </div>
      </div>
    </Modal>
  );
}
