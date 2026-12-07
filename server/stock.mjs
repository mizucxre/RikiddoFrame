// Поиск бесплатных стоковых видео и фото (Pexels, Pixabay) по ключам пользователя.
import { readSettings } from './paths.mjs';

const TIMEOUT = 20000;

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT) });
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error('сток отклонил ключ — проверьте его'), { status: 400 });
  if (res.status === 429) throw Object.assign(new Error('сток временно ограничил запросы — попробуйте позже'), { status: 429 });
  if (!res.ok) throw new Error(`сток ответил ${res.status}`);
  return res.json();
}

/** Из вариантов одного ролика берём mp4 поближе к 1080p */
function pickVideo(files) {
  const mp4 = files.filter((f) => f.url && (!f.type || /mp4/.test(f.type)) && f.width && f.height);
  if (!mp4.length) return null;
  const score = (f) => Math.abs(Math.min(f.width, f.height) - 1080) + (Math.min(f.width, f.height) > 1440 ? 2000 : 0);
  return mp4.sort((a, b) => score(a) - score(b))[0];
}

async function pexels(key, q, kind, orientation, count) {
  const params = new URLSearchParams({ query: q, per_page: String(count) });
  if (orientation) params.set('orientation', orientation);
  if (kind === 'video') {
    const data = await getJson(`https://api.pexels.com/videos/search?${params}`, { Authorization: key });
    return (data.videos ?? []).flatMap((v) => {
      const f = pickVideo((v.video_files ?? []).map((x) => ({ url: x.link, type: x.file_type, width: x.width, height: x.height })));
      return f ? [{ id: `pexels-v-${v.id}`, source: 'Pexels', kind: 'video', thumb: v.image, url: f.url, width: f.width, height: f.height, duration: v.duration, author: v.user?.name ?? '', page: v.url }] : [];
    });
  }
  const data = await getJson(`https://api.pexels.com/v1/search?${params}`, { Authorization: key });
  return (data.photos ?? []).map((ph) => ({
    id: `pexels-p-${ph.id}`, source: 'Pexels', kind: 'image', thumb: ph.src?.medium, url: ph.src?.large2x || ph.src?.original, width: ph.width, height: ph.height, duration: 0, author: ph.photographer ?? '', page: ph.url,
  }));
}

async function pixabay(key, q, kind, orientation, count) {
  const params = new URLSearchParams({ key, q, per_page: String(Math.max(3, count)), safesearch: 'true' });
  if (kind === 'video') {
    const data = await getJson(`https://pixabay.com/api/videos/?${params}`);
    return (data.hits ?? []).flatMap((v) => {
      const files = Object.values(v.videos ?? {}).map((x) => ({ url: x.url, width: x.width, height: x.height, thumb: x.thumbnail }));
      const f = pickVideo(files);
      if (!f) return [];
      if (orientation === 'portrait' && f.width > f.height) return [];
      if (orientation === 'landscape' && f.height > f.width) return [];
      return [{ id: `pixabay-v-${v.id}`, source: 'Pixabay', kind: 'video', thumb: f.thumb, url: f.url, width: f.width, height: f.height, duration: v.duration, author: v.user ?? '', page: v.pageURL }];
    });
  }
  params.set('image_type', 'photo');
  if (orientation) params.set('orientation', orientation === 'portrait' ? 'vertical' : 'horizontal');
  const data = await getJson(`https://pixabay.com/api/?${params}`);
  return (data.hits ?? []).map((h) => ({
    id: `pixabay-p-${h.id}`, source: 'Pixabay', kind: 'image', thumb: h.webformatURL, url: h.largeImageURL, width: h.imageWidth, height: h.imageHeight, duration: 0, author: h.user ?? '', page: h.pageURL,
  }));
}

export function stockStatus() {
  const s = readSettings();
  return { pexels: Boolean(s.pexelsApiKey), pixabay: Boolean(s.pixabayApiKey) };
}

/**
 * @param {{q: string, kind?: 'video'|'image', orientation?: 'portrait'|'landscape'|'', count?: number}} opts
 */
export async function searchStock({ q, kind = 'video', orientation = '', count = 12 }) {
  const query = String(q ?? '').trim();
  if (!query) throw Object.assign(new Error('пустой запрос'), { status: 400 });
  const s = readSettings();
  if (!s.pexelsApiKey && !s.pixabayApiKey) {
    throw Object.assign(new Error('не задан ключ стока. Бесплатный ключ: pexels.com/api или pixabay.com/api/docs — вставьте его в «Медиа» → «Стоки»'), { status: 400, needKey: true });
  }
  const k = kind === 'image' ? 'image' : 'video';
  const n = Math.min(30, Math.max(1, Math.round(Number(count) || 12)));
  const jobs = [];
  if (s.pexelsApiKey) jobs.push(pexels(s.pexelsApiKey, query, k, orientation, n));
  if (s.pixabayApiKey) jobs.push(pixabay(s.pixabayApiKey, query, k, orientation, n));
  const settled = await Promise.allSettled(jobs);
  const ok = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) throw settled[0].reason;
  // чередуем источники, чтобы в выдаче были оба
  const out = [];
  for (let i = 0; out.length < n && ok.some((list) => i < list.length); i++) for (const list of ok) if (list[i] && out.length < n) out.push(list[i]);
  return out;
}
