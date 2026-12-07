import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.RIKIDDO_DATA ? path.resolve(process.env.RIKIDDO_DATA) : path.join(APP_ROOT, 'data');
export const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
export const LIBRARY_DIR = path.join(DATA_DIR, 'library');
export const WORK_DIR = path.join(DATA_DIR, 'ai-workdir');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

for (const dir of [DATA_DIR, PROJECTS_DIR, LIBRARY_DIR, WORK_DIR]) fs.mkdirSync(dir, { recursive: true });

const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
export function safeId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw Object.assign(new Error('недопустимый идентификатор'), { status: 400 });
  return id;
}

export function projectDir(pid) {
  return path.join(PROJECTS_DIR, safeId(pid));
}
export function ensureProjectDirs(pid) {
  const dir = projectDir(pid);
  for (const sub of ['media', 'cache', 'exports']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  return dir;
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
export function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

export function readSettings() {
  return readJson(SETTINGS_FILE, {});
}
export function patchSettings(patch) {
  const next = { ...readSettings(), ...patch };
  writeJson(SETTINGS_FILE, next);
  return next;
}

export const uid = (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

// ---------- память о стиле пользователя ----------
// Короткие заметки о вкусе (шрифты, цвета, темп). AI получает их в каждом запросе и сам дополняет.

const STYLE_FILE = path.join(DATA_DIR, 'style.md');
const STYLE_LIMIT = 3000;
export function readStyle() {
  try {
    return fs.readFileSync(STYLE_FILE, 'utf8').slice(0, STYLE_LIMIT);
  } catch {
    return '';
  }
}
export function writeStyle(notes) {
  const text = String(notes ?? '').replace(/\r/g, '').trim().slice(0, STYLE_LIMIT);
  if (text) fs.writeFileSync(STYLE_FILE, text);
  else fs.rmSync(STYLE_FILE, { force: true });
  return text;
}
