// Экспорт со стороны редактора: рисуем каждый кадр тем же кодом, что и превью,
// и отправляем сырые пиксели серверу, где ffmpeg кодирует их и подмешивает звук.
import { api } from '../api';
import { getState } from '../state/store';
import { projectDuration } from '../state/ops';
import { ExactRenderer, type SourcePiece } from './exact';
import { naturalSize } from './draw';
import { engine } from './engine';
import type { Project } from '../types';
import { tx } from '../i18n';
import { clipWindow } from './transitions';

export interface ExportSettings {
  scale: number;
  quality: 'high' | 'normal' | 'draft';
  gpu: boolean;
  name: string;
}

export interface ExportProgress { frame: number; total: number; speed: number; phase: 'prepare' | 'audio' | 'video' | 'finish' }
export interface ExportResult { file: string; url: string; name: string; encoder: string; seconds: number; warnings: string[] }

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Какие участки исходников понадобятся и в каком размере */
function planPieces(p: Project, outScale: number) {
  const hidden = new Set(p.tracks.filter((t) => t.hidden || t.kind !== 'video').map((t) => t.id));
  const byAsset = new Map<string, { from: number; to: number; limit: number }[]>();
  for (const c of p.clips) {
    if (c.type !== 'video' || hidden.has(c.trackId)) continue;
    const a = p.assets.find((x) => x.id === c.assetId);
    if (!a || !a.duration) continue;
    const fps = a.fps || 30;
    // запас по краям — на переходы: клип доигрывает за стык
    const [w0, w1] = clipWindow(p, c);
    const from = Math.max(0, Math.floor((c.in - (c.start - w0) * c.speed - 0.25) * fps) / fps);
    const to = Math.min(a.duration, c.in + (w1 - c.start) * c.speed + 0.25);
    const n = naturalSize(p, c);
    const maxScale = Math.max(c.scale, ...(c.keyframes.scale ?? []).map((k) => k.v)) * (c.animIn.type === 'zoomOut' || c.animOut.type === 'zoomOut' ? 1.35 : 1);
    const need = Math.max(n.w / Math.max(0.05, 1 - c.crop.l - c.crop.r), n.h / Math.max(0.05, 1 - c.crop.t - c.crop.b)) * maxScale * outScale;
    const limit = Math.min(Math.max(a.width, a.height), Math.ceil(need / 16) * 16);
    const list = byAsset.get(a.id) ?? [];
    list.push({ from, to, limit });
    byAsset.set(a.id, list);
  }
  const items: { assetId: string; from: number; to: number; limit: number }[] = [];
  for (const [assetId, list] of byAsset) {
    list.sort((x, y) => x.from - y.from);
    let cur = { ...list[0] };
    for (const r of list.slice(1)) {
      if (r.from <= cur.to + 2) {
        cur.to = Math.max(cur.to, r.to);
        cur.limit = Math.max(cur.limit, r.limit);
      } else {
        items.push({ assetId, ...cur });
        cur = { ...r };
      }
    }
    items.push({ assetId, ...cur });
  }
  return items;
}

/** Уровень H.264 по размеру кадра и частоте */
function avcCodec(W: number, H: number, fps: number): string {
  const mbps = Math.ceil(W / 16) * Math.ceil(H / 16) * fps;
  return mbps <= 245760 ? 'avc1.640028' : mbps <= 589824 ? 'avc1.640032' : mbps <= 983040 ? 'avc1.640033' : 'avc1.640034';
}

function encoderConfig(W: number, H: number, fps: number, quality: ExportSettings['quality']): VideoEncoderConfig {
  const bpp = quality === 'high' ? 0.2 : quality === 'draft' ? 0.05 : 0.11;
  return {
    codec: avcCodec(W, H, fps),
    width: W,
    height: H,
    framerate: fps,
    bitrate: Math.round(Math.max(600_000, W * H * fps * bpp)),
    bitrateMode: 'variable',
    hardwareAcceleration: 'prefer-hardware',
    latencyMode: 'quality',
    avc: { format: 'annexb' },
  };
}

async function hardwareEncoderAvailable(config: VideoEncoderConfig): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return false;
  try {
    return Boolean((await VideoEncoder.isConfigSupported(config)).supported);
  } catch {
    return false;
  }
}

/** Очередь запросов к серверу: строго по порядку, не больше трёх в полёте */
function makeUploader() {
  let failure: Error | null = null;
  let inFlight = 0;
  let chain: Promise<void> = Promise.resolve();
  let wake: (() => void) | null = null;
  return {
    push(url: string, body: BodyInit) {
      inFlight++;
      chain = chain.then(async () => {
        try {
          if (failure) return;
          const res = await fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } });
          if (!res.ok) failure = new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error || tx('сервер отклонил данные ({0})', res.status));
        } catch (e) {
          failure = e as Error;
        } finally {
          inFlight--;
          wake?.();
        }
      });
    },
    async room(max = 2) {
      while (inFlight > max) await new Promise<void>((r) => (wake = r));
    },
    async drain() {
      await chain;
      if (failure) throw failure;
    },
    check() {
      if (failure) throw failure;
    },
  };
}

export async function runExport(settings: ExportSettings, onProgress: (p: ExportProgress) => void, signal: AbortSignal): Promise<ExportResult> {
  engine.pause();
  const p = getState().project;
  const duration = projectDuration(p);
  const total = Math.ceil(duration * p.fps - 1e-6);
  if (total < 1) throw new Error(tx('проект пустой — нечего экспортировать'));
  const W = even(p.width * settings.scale), H = even(p.height * settings.scale);
  const startedAt = performance.now();

  onProgress({ frame: 0, total, speed: 0, phase: 'prepare' });
  const plan = planPieces(p, settings.scale);
  const pieces = plan.length ? (await api<{ items: SourcePiece[] }>('/api/export/prepare', { body: { pid: p.id, items: plan }, signal })).items : [];

  // быстрый путь: кадры сжимает видеокарта прямо в редакторе, на сервер уходит готовый H.264
  const config = encoderConfig(W, H, p.fps, settings.quality);
  const fast = settings.gpu && (await hardwareEncoderAvailable(config));

  onProgress({ frame: 0, total, speed: 0, phase: 'audio' });
  const session = await api<{ id: string; encoder: string }>('/api/export/start', {
    body: {
      pid: p.id, project: p, width: W, height: H, fps: p.fps, totalFrames: total, quality: settings.quality, gpu: settings.gpu,
      fileName: settings.name, mode: fast ? 'h264' : 'raw',
    },
    signal,
  });
  const renderStart = performance.now();
  const up = makeUploader();
  const report = (i: number) => {
    if (i % 3 === 0 || i === total - 1) {
      const elapsed = (performance.now() - renderStart) / 1000;
      onProgress({ frame: i + 1, total, speed: (i + 1) / Math.max(0.001, elapsed), phase: 'video' });
    }
  };
  const renderer = new ExactRenderer(p, W, H, { readback: !fast, pieces });
  let encoder: VideoEncoder | null = null;

  try {
    if (fast) {
      let encodeError: Error | null = null;
      let pending: Uint8Array[] = [];
      let pendingBytes = 0;
      let pendingFrames = 0;
      let color = '';
      const flush = () => {
        if (!pendingBytes) return;
        up.push(`/api/export/chunk?id=${session.id}&frames=${pendingFrames}${color}`, new Blob(pending as BlobPart[]));
        pending = [];
        pendingBytes = 0;
        pendingFrames = 0;
      };
      encoder = new VideoEncoder({
        output: (chunk, meta) => {
          const cs = meta?.decoderConfig?.colorSpace;
          if (cs && !color) color = `&matrix=${cs.matrix ?? ''}&primaries=${cs.primaries ?? ''}&transfer=${cs.transfer ?? ''}&fullRange=${String(cs.fullRange)}`;
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          pending.push(data);
          pendingBytes += data.byteLength;
          pendingFrames++;
          if (pendingBytes > 1_500_000) flush();
        },
        error: (e) => {
          encodeError = e;
        },
      });
      encoder.configure(config);
      const frameUs = 1e6 / p.fps;
      for (let i = 0; i < total; i++) {
        if (signal.aborted) throw new DOMException(tx('Экспорт отменён'), 'AbortError');
        if (encodeError) throw encodeError;
        up.check();
        await renderer.render(i / p.fps);
        const frame = new VideoFrame(renderer.canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
        encoder.encode(frame, { keyFrame: i % Math.max(1, Math.round(p.fps * 2)) === 0 });
        frame.close();
        // не даём очереди кодировщика разрастаться
        while (encoder.encodeQueueSize > 6 && !encodeError) await new Promise<void>((r) => encoder!.addEventListener('dequeue', () => r(), { once: true }));
        await up.room(3);
        report(i);
      }
      await encoder.flush();
      if (encodeError) throw encodeError;
      flush();
    } else {
      for (let i = 0; i < total; i++) {
        if (signal.aborted) throw new DOMException(tx('Экспорт отменён'), 'AbortError');
        up.check();
        await renderer.render(i / p.fps);
        up.push(`/api/export/frame?id=${session.id}`, renderer.ctx.getImageData(0, 0, W, H).data.buffer as ArrayBuffer);
        await up.room(2);
        report(i);
      }
    }
    await up.drain();
    onProgress({ frame: total, total, speed: 0, phase: 'finish' });
    const done = await api<{ file: string; url: string; name: string; encoder: string }>(`/api/export/finish?id=${session.id}`, { method: 'POST' });
    return { ...done, seconds: (performance.now() - startedAt) / 1000, warnings: renderer.errors };
  } catch (e) {
    void fetch(`/api/export/cancel?id=${session.id}`, { method: 'POST', keepalive: true }).catch(() => {});
    throw e;
  } finally {
    if (encoder && encoder.state !== 'closed') encoder.close();
    renderer.dispose();
  }
}
