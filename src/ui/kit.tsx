// Мелкие общие детали интерфейса.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getState, useStore } from '../state/store';
import type { Project } from '../types';
import { tx } from '../i18n';

export function formatTime(t: number, fps: number): string {
  const total = Math.max(0, Math.round(t * fps));
  const f = total % Math.round(fps);
  const s = Math.floor(total / Math.round(fps));
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(f).padStart(2, '0')}`;
}

export function formatDuration(t: number): string {
  if (!Number.isFinite(t) || t <= 0) return '0:00';
  const s = Math.round(t);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Окно, в котором живёт элемент: панели могут быть вынесены в отдельные окна */
export const winOf = (target: EventTarget | null): Window => ((target as Element | null)?.ownerDocument?.defaultView ?? window);

/** Следить за указателем до отпускания — в том окне, где начался жест */
export function trackPointer(e: { target: EventTarget | null }, onMove: (ev: PointerEvent) => void, onUp?: () => void) {
  const win = winOf(e.target);
  const up = () => {
    win.removeEventListener('pointermove', onMove);
    win.removeEventListener('pointerup', up);
    win.removeEventListener('pointercancel', up);
    onUp?.();
  };
  win.addEventListener('pointermove', onMove);
  win.addEventListener('pointerup', up);
  win.addEventListener('pointercancel', up);
}

/** Правка проекта из поля ввода: внутри «жеста» правки склеиваются в один шаг отмены */
export function edit(fn: (draft: Project) => void) {
  const st = getState();
  if (st.gestureBase) st.gestureUpdate(fn);
  else st.commit(fn);
}
export const gesture = {
  start: () => getState().gestureStart(),
  end: () => getState().gestureEnd(),
};

export function IconButton(props: { title: string; onClick?: (e: React.MouseEvent) => void; active?: boolean; disabled?: boolean; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      className={`icon-btn${props.active ? ' active' : ''}${props.className ? ` ${props.className}` : ''}`}
      title={props.title}
      aria-label={props.title}
      aria-pressed={props.active}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

export function Section(props: { title: string; children: ReactNode; action?: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(props.defaultOpen !== false);
  return (
    <section className="section">
      <header className="section-head">
        <button type="button" className="section-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className={`chev${open ? ' open' : ''}`}>›</span>
          {props.title}
        </button>
        {props.action}
      </header>
      {open && <div className="section-body">{props.children}</div>}
    </section>
  );
}

export function Row(props: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="row" title={props.hint}>
      <span className="row-label">{props.label}</span>
      <span className="row-control">{props.children}</span>
    </label>
  );
}

/** Числовое поле: пока человек печатает, держим его текст; в проект уходит только корректное число */
export function NumberField(props: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; digits?: number; suffix?: string; width?: number }) {
  const digits = props.digits ?? 2;
  const shown = Number.isFinite(props.value) ? String(Math.round(props.value * 10 ** digits) / 10 ** digits) : '';
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <span className="num" style={props.width ? { width: props.width } : undefined}>
      <input
        type="number"
        value={draft ?? shown}
        min={props.min}
        max={props.max}
        step={props.step ?? 0.01}
        onFocus={() => {
          setDraft(shown);
          gesture.start();
        }}
        onBlur={() => {
          setDraft(null);
          gesture.end();
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value !== '' && Number.isFinite(v)) {
            props.onChange(Math.min(props.max ?? Infinity, Math.max(props.min ?? -Infinity, v)));
          }
        }}
      />
      {props.suffix && <i>{props.suffix}</i>}
    </span>
  );
}

export function Slider(props: { value: number; onChange: (v: number) => void; min: number; max: number; step?: number; digits?: number; suffix?: string }) {
  return (
    <span className="slider">
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 0.01}
        value={Number.isFinite(props.value) ? props.value : props.min}
        onPointerDown={gesture.start}
        onPointerUp={gesture.end}
        onKeyDown={gesture.start}
        onBlur={gesture.end}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      <NumberField value={props.value} onChange={props.onChange} min={props.min} max={props.max} step={props.step} digits={props.digits} suffix={props.suffix} width={62} />
    </span>
  );
}

export function TextField(props: { value: string; onChange: (v: string) => void; multiline?: boolean; placeholder?: string; rows?: number; mono?: boolean }) {
  const common = {
    value: props.value,
    placeholder: props.placeholder,
    onFocus: gesture.start,
    onBlur: gesture.end,
    className: `text-input${props.mono ? ' mono' : ''}`,
    spellCheck: false,
  };
  return props.multiline ? (
    <textarea {...common} rows={props.rows ?? 3} onChange={(e) => props.onChange(e.target.value)} />
  ) : (
    <input type="text" {...common} onChange={(e) => props.onChange(e.target.value)} />
  );
}

const HEX = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i;

export function ColorField(props: { value: string; onChange: (v: string) => void; allowEmpty?: boolean }) {
  const hex = HEX.test(props.value) ? (props.value.length === 4 ? `#${[...props.value.slice(1)].map((c) => c + c).join('')}` : props.value) : '#000000';
  return (
    <span className="color">
      <input type="color" value={hex} onFocus={gesture.start} onBlur={gesture.end} onChange={(e) => props.onChange(e.target.value)} aria-label={tx('Цвет')} />
      <input
        type="text"
        className="text-input"
        value={props.value}
        placeholder={props.allowEmpty ? tx('нет') : '#ffffff'}
        spellCheck={false}
        onFocus={gesture.start}
        onBlur={gesture.end}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </span>
  );
}

export function Select<T extends string | number>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; title?: string }) {
  return (
    <select
      className="select"
      title={props.title}
      value={String(props.value)}
      onChange={(e) => {
        const hit = props.options.find((o) => String(o.value) === e.target.value);
        if (hit) props.onChange(hit.value);
      }}
    >
      {props.options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Toggle(props: { value: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.target.checked)} />
      <span className="toggle-track" />
      {props.label && <span>{props.label}</span>}
    </label>
  );
}

export function Modal(props: { title: string; onClose?: () => void; children: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose?.();
    window.addEventListener('keydown', onKey);
    ref.current?.querySelector<HTMLElement>('button, input, select, textarea')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && props.onClose?.()}>
      <div className="modal" style={{ width: props.width ?? 460 }} role="dialog" aria-modal="true" aria-label={props.title} ref={ref}>
        <header className="modal-head">
          <h2>{props.title}</h2>
          {props.onClose && (
            <button type="button" className="icon-btn" onClick={props.onClose} aria-label={tx('Закрыть')}>
              ✕
            </button>
          )}
        </header>
        <div className="modal-body">{props.children}</div>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
