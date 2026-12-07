import { td, tx } from './i18n';
// Общение с локальным сервером RikiddoFrame.

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: opts.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: opts.signal,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw Object.assign(new Error(td((data as { error?: string } | null)?.error) || tx('ошибка сервера ({0})', res.status)), { data, status: res.status });
  return data as T;
}

/** Залить файл в проект. onProgress получает долю 0..1 */
export function uploadFile<T>(pid: string, file: Blob, name: string, opts: { source?: string; onProgress?: (k: number) => void } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const q = new URLSearchParams({ name });
    if (opts.source) q.set('source', opts.source);
    xhr.open('POST', `/api/projects/${pid}/media?${q}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && opts.onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data: { error?: string } | null = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new Error(td(data?.error) || tx('ошибка загрузки ({0})', xhr.status)));
    };
    xhr.onerror = () => reject(new Error(tx('сервер недоступен')));
    xhr.send(file);
  });
}

type Listener = (msg: Record<string, unknown>) => void;

class Socket {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private queue: string[] = [];
  private retry = 0;

  connect() {
    if (this.ws && this.ws.readyState <= 1) return;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      for (const m of this.queue.splice(0)) ws.send(m);
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      this.listeners.forEach((fn) => fn(msg));
    };
    ws.onclose = () => {
      this.ws = null;
      this.retry = Math.min(this.retry + 1, 6);
      setTimeout(() => this.connect(), 300 * 2 ** this.retry);
    };
  }

  on(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  send(msg: unknown) {
    const data = JSON.stringify(msg);
    if (this.ws?.readyState === 1) this.ws.send(data);
    else this.queue.push(data);
  }
}

export const socket = new Socket();

declare global {
  interface Window {
    /** Мост настольной версии (Electron). В браузере его нет. */
    rikiddo?: {
      isDesktop: true;
      listSources(): Promise<{ id: string; name: string; kind: 'screen' | 'window' }[]>;
      selectSource(id: string): Promise<void>;
      pathForFile(file: File): string;
      setZoom?(factor: number): Promise<void>;
      windowAction?(action: 'close' | 'fullscreen' | 'devtools' | 'reload'): Promise<void>;
    };
  }
}
