// Запись экрана и окон. В настольной версии источник выбирается программно,
// в браузере — системным диалогом. Каждую запись подтверждает человек.
import { uploadFile } from './api';
import { registerAsset } from './actions';
import { getState, useStore, type CaptureRequest } from './state/store';
import type { Asset } from './types';
import { tx } from './i18n';

export interface CaptureSource { id: string; name: string; kind: 'screen' | 'window' }

export async function listSources(): Promise<CaptureSource[]> {
  if (!window.rikiddo) return [];
  try {
    return await window.rikiddo.listSources();
  } catch {
    return [];
  }
}

const stamp = () => new Date().toLocaleString('sv-SE').replace(/:/g, '-').slice(0, 16);

/** Сама запись. Вызывается из обработчика клика в диалоге подтверждения. */
export async function performCapture(
  req: Pick<CaptureRequest, 'mode' | 'sourceId' | 'duration'>,
  onTick: (secondsLeft: number) => void,
  stop: AbortSignal,
): Promise<{ blob: Blob; name: string }> {
  if (req.mode === 'audio') return recordMicrophone(req.duration, onTick, stop);
  if (window.rikiddo && req.sourceId) await window.rikiddo.selectSource(req.sourceId);
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
  const end = () => stream.getTracks().forEach((t) => t.stop());
  try {
    if (req.mode === 'image') {
      const video = document.createElement('video');
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      await new Promise((r) => setTimeout(r, 350));
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d')!.drawImage(video, 0, 0);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
      if (!blob) throw new Error(tx('не удалось сделать снимок'));
      return { blob, name: tx('Снимок экрана {0}.png', stamp()) };
    }
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) ?? 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 16_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise<void>((resolve) => (rec.onstop = () => resolve()));
    rec.start(500);
    const started = performance.now();
    const finish = () => rec.state !== 'inactive' && rec.stop();
    stop.addEventListener('abort', finish);
    stream.getVideoTracks()[0]?.addEventListener('ended', finish);
    const timer = window.setInterval(() => {
      const left = req.duration - (performance.now() - started) / 1000;
      onTick(Math.max(0, left));
      if (left <= 0) finish();
    }, 100);
    await stopped;
    clearInterval(timer);
    return { blob: new Blob(chunks, { type: 'video/webm' }), name: tx('Запись экрана {0}.webm', stamp()) };
  } finally {
    end();
  }
}

/** Запись голоса с микрофона */
async function recordMicrophone(maxSeconds: number, onTick: (secondsLeft: number) => void, stop: AbortSignal): Promise<{ blob: Blob; name: string }> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
  try {
    const mime = ['audio/webm;codecs=opus', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m)) ?? 'audio/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 192_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise<void>((resolve) => (rec.onstop = () => resolve()));
    rec.start(500);
    const started = performance.now();
    const finish = () => rec.state !== 'inactive' && rec.stop();
    stop.addEventListener('abort', finish);
    const timer = window.setInterval(() => {
      const left = maxSeconds - (performance.now() - started) / 1000;
      onTick(Math.max(0, left));
      if (left <= 0) finish();
    }, 100);
    await stopped;
    clearInterval(timer);
    return { blob: new Blob(chunks, { type: 'audio/webm' }), name: tx('Запись голоса {0}.webm', stamp()) };
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

/** Показать диалог записи и дождаться результата. null — человек отказался. */
export async function requestCapture(opts: Omit<CaptureRequest, 'resolve'>): Promise<Asset | null> {
  if (getState().capture) throw new Error(tx('запись уже идёт'));
  const result = await new Promise<{ blob: Blob; name: string } | null>((resolve) => {
    useStore.setState({ capture: { ...opts, resolve } });
  });
  useStore.setState({ capture: null });
  if (!result) return null;
  const pid = getState().project.id;
  const asset = await uploadFile<Asset>(pid, result.blob, result.name, { source: 'capture' });
  registerAsset(asset);
  return asset;
}
