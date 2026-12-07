import { tx } from '../i18n';
// Песочница для элементов, написанных ИИ. Код исполняется в изолированном iframe:
// без доступа к странице, диску и сети (sandbox + CSP default-src 'none').
// Наружу возвращается только готовая картинка кадра.

const SANDBOX_HTML = `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'">
</head><body><script>
"use strict";
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = {
  linear: t => t,
  inQuad: t => t * t,
  outQuad: t => 1 - (1 - t) * (1 - t),
  inOutQuad: t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2,
  inCubic: t => t * t * t,
  outCubic: t => 1 - Math.pow(1 - t, 3),
  inOutCubic: t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2,
  inExpo: t => t === 0 ? 0 : Math.pow(2, 10 * t - 10),
  outExpo: t => t === 1 ? 1 : 1 - Math.pow(2, -10 * t),
  outBack: t => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
  outElastic: t => (t === 0 || t === 1) ? t : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI / 3)) + 1,
  outBounce: t => { const n = 7.5625, d = 2.75; if (t < 1 / d) return n * t * t; if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75; if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375; return n * (t -= 2.625 / d) * t + 0.984375; },
};
const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123; return x - Math.floor(x); };
const u = {
  clamp, lerp, ease,
  /** прогресс 0..1 отрезка [from, to] */
  prog: (t, from, to) => clamp((t - from) / Math.max(1e-6, to - from)),
  map: (v, a, b, c, d) => c + (d - c) * clamp((v - a) / (b - a)),
  /** детерминированное случайное число 0..1 по номеру */
  rand: hash,
  /** плавный шум 0..1 */
  noise: x => { const i = Math.floor(x), f = x - i, s = f * f * (3 - 2 * f); return lerp(hash(i), hash(i + 1), s); },
  /** разбить текст на строки по ширине (шрифт должен быть уже задан в ctx.font) */
  wrap: (ctx, text, maxW) => {
    const out = [];
    for (const para of String(text).split('\\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const probe = line ? line + ' ' + word : word;
        if (line && ctx.measureText(probe).width > maxW) { out.push(line); line = word; } else line = probe;
      }
      out.push(line);
    }
    return out;
  },
  roundRect: (ctx, x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2)); },
};
const cache = new Map();
const SIGN = { render: 'function render(ctx, t, p, W, H, dur, u)', effect: 'function effect(ctx, src, t, p, W, H, dur, u)', run: 'function run(project, p, u)' };
function compile(code, name) {
  const key = name + '\\u0000' + code;
  let fn = cache.get(key);
  if (!fn) {
    fn = new Function(code + '\\n;return typeof ' + name + ' === "function" ? ' + name + ' : null;')();
    if (!fn) throw new Error('код должен объявлять ' + SIGN[name]);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    cache.set(key, fn);
  }
  return fn;
}
let canvas = null, ctx = null;
function surface(m) {
  const w = Math.max(1, Math.round(m.W * m.scale)), h = Math.max(1, Math.round(m.H * m.scale));
  if (!canvas || canvas.width !== w || canvas.height !== h) { canvas = new OffscreenCanvas(w, h); ctx = canvas.getContext('2d', { willReadFrequently: false }); }
  ctx.reset();
  ctx.scale(w / m.W, h / m.H);
  return ctx;
}
onmessage = (e) => {
  const m = e.data;
  if (!m) return;
  try {
    if (m.type === 'render') {
      const fn = compile(m.code, 'render');
      fn(surface(m), m.t, m.params, m.W, m.H, m.dur, u);
      const bitmap = canvas.transferToImageBitmap();
      parent.postMessage({ type: 'frame', id: m.id, bitmap }, '*', [bitmap]);
    } else if (m.type === 'effect') {
      // цепочка эффектов: выход одного — вход следующего
      let src = m.bitmap;
      for (const step of m.chain) {
        const fn = compile(step.code, 'effect');
        fn(surface(m), src, m.t, step.params, m.W, m.H, m.dur, u);
        const next = canvas.transferToImageBitmap();
        src.close();
        src = next;
      }
      parent.postMessage({ type: 'frame', id: m.id, bitmap: src }, '*', [src]);
    } else if (m.type === 'script') {
      const fn = compile(m.code, 'run');
      const value = fn(m.project, m.params, u);
      parent.postMessage({ type: 'frame', id: m.id, value: JSON.parse(JSON.stringify(value === undefined ? null : value)) }, '*');
    }
  } catch (err) {
    if (m.bitmap && m.bitmap.close) m.bitmap.close();
    parent.postMessage({ type: 'frame', id: m.id, error: String((err && err.message) || err) }, '*');
  }
};
parent.postMessage({ type: 'ready' }, '*');
</script></body></html>`;

export interface RenderRequest {
  code: string;
  t: number;
  dur: number;
  params: Record<string, unknown>;
  W: number;
  H: number;
  scale: number;
}

export interface EffectRequest {
  chain: { code: string; params: Record<string, unknown> }[];
  bitmap: ImageBitmap;
  t: number;
  dur: number;
  W: number;
  H: number;
  scale: number;
}

interface Pending {
  resolve: (b: never) => void;
  reject: (e: Error) => void;
  timer: number;
}

const RENDER_TIMEOUT = 4000;

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? {})) as T;
}

export class ComponentHost {
  private iframe: HTMLIFrameElement | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<number, Pending>();
  private seq = 1;
  private onMessage = (e: MessageEvent) => {
    if (!this.iframe || e.source !== this.iframe.contentWindow) return;
    const m = e.data;
    if (m?.type !== 'frame') return;
    const p = this.pending.get(m.id);
    if (!p) {
      m.bitmap?.close?.();
      return;
    }
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(m.error));
    else p.resolve((m.bitmap ?? m.value) as never);
  };

  constructor() {
    window.addEventListener('message', this.onMessage);
  }

  private boot(): Promise<void> {
    if (this.ready) return this.ready;
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden;left:-10px;top:-10px';
    iframe.srcdoc = SANDBOX_HTML;
    this.iframe = iframe;
    this.ready = new Promise<void>((resolve) => {
      const onReady = (e: MessageEvent) => {
        if (e.source === iframe.contentWindow && e.data?.type === 'ready') {
          window.removeEventListener('message', onReady);
          resolve();
        }
      };
      window.addEventListener('message', onReady);
    });
    document.body.appendChild(iframe);
    return this.ready;
  }

  /** Перезапуск песочницы: зависший код (бесконечный цикл) убивается вместе с iframe */
  private restart(reason: string) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
    this.iframe?.remove();
    this.iframe = null;
    this.ready = null;
  }

  private async call<T>(message: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    await this.boot();
    const id = this.seq++;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (this.pending.has(id)) this.restart(tx('код выполняется слишком долго (больше 4 с) — возможно, в нём бесконечный цикл'));
      }, RENDER_TIMEOUT);
      this.pending.set(id, { resolve: resolve as (b: never) => void, reject, timer });
      this.iframe!.contentWindow!.postMessage({ ...message, id }, '*', transfer);
    });
  }

  /** Нарисовать кадр элемента */
  render(req: RenderRequest): Promise<ImageBitmap> {
    return this.call<ImageBitmap>({ type: 'render', ...req, params: plain(req.params) });
  }

  /** Пропустить картинку клипа через цепочку эффектов. Входная картинка передаётся песочнице насовсем. */
  effect(req: EffectRequest): Promise<ImageBitmap> {
    return this.call<ImageBitmap>({ type: 'effect', ...req, chain: req.chain.map((s) => ({ code: s.code, params: plain(s.params) })) }, [req.bitmap]);
  }

  /** Выполнить сценарий: функция получает описание проекта и возвращает список операций */
  script(code: string, project: unknown, params: Record<string, unknown>): Promise<unknown> {
    return this.call<unknown>({ type: 'script', code, project: plain(project), params: plain(params) });
  }
}

export const componentHost = new ComponentHost();
