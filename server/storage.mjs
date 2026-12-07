// Проекты и библиотека — обычные JSON-файлы в папке data.
import fs from 'node:fs';
import path from 'node:path';
import { LIBRARY_DIR, PROJECTS_DIR, ensureProjectDirs, projectDir, readJson, safeId, uid, writeJson } from './paths.mjs';
import { STARTER_LIBRARY } from './starter-library.mjs';
import { STARTER_LIBRARY_2 } from './starter-library-2.mjs';
import { STARTER_LIBRARY_3 } from './starter-library-3.mjs';

// ---------- проекты ----------

export function listProjects() {
  const out = [];
  for (const id of fs.readdirSync(PROJECTS_DIR)) {
    const file = path.join(PROJECTS_DIR, id, 'project.json');
    if (!fs.existsSync(file)) continue;
    const p = readJson(file, null);
    if (!p) continue;
    let duration = 0;
    for (const c of p.clips ?? []) duration = Math.max(duration, c.start + c.duration);
    out.push({ id: p.id, name: p.name, width: p.width, height: p.height, duration, clips: p.clips?.length ?? 0, updatedAt: fs.statSync(file).mtimeMs });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadProject(id) {
  const p = readJson(path.join(projectDir(id), 'project.json'), null);
  if (!p) throw Object.assign(new Error('проект не найден'), { status: 404 });
  return p;
}

export function saveProject(id, project) {
  if (!project || project.id !== id) throw Object.assign(new Error('id проекта не совпадает'), { status: 400 });
  ensureProjectDirs(id);
  writeJson(path.join(projectDir(id), 'project.json'), project);
}

export function deleteProject(id) {
  fs.rmSync(projectDir(id), { recursive: true, force: true });
}

// ---------- библиотека ----------

/** Стартовый набор: каждая запись добавляется один раз. Удалённое пользователем не возвращается,
 *  а новые записи из свежих версий программы — доезжают. */
function seedLibrary() {
  const marker = path.join(LIBRARY_DIR, '.seeded');
  const done = readJson(marker, null);
  const seeded = new Set(Array.isArray(done) ? done : []);
  // маркер старого формата означал «весь тогдашний набор уже выдан»
  if (done !== null && !Array.isArray(done)) for (const f of fs.readdirSync(LIBRARY_DIR)) if (f.startsWith('lib_')) seeded.add(f.replace(/\.json$/, ''));
  const now = Date.now();
  let changed = false;
  for (const item of [...STARTER_LIBRARY, ...STARTER_LIBRARY_2, ...STARTER_LIBRARY_3]) {
    if (seeded.has(item.id)) continue;
    writeJson(path.join(LIBRARY_DIR, `${item.id}.json`), { tags: [], uses: 0, createdAt: now, updatedAt: now, ...item });
    seeded.add(item.id);
    changed = true;
  }
  if (changed || !Array.isArray(done)) writeJson(marker, [...seeded]);
}
seedLibrary();

export function listLibrary() {
  const out = [];
  for (const f of fs.readdirSync(LIBRARY_DIR)) {
    if (!f.endsWith('.json')) continue;
    const item = readJson(path.join(LIBRARY_DIR, f), null);
    if (item?.id) out.push(item);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

const KINDS = new Set(['component', 'preset', 'template', 'effect', 'script']);

export function saveLibraryItem(input) {
  if (!input || !KINDS.has(input.kind)) throw Object.assign(new Error('kind: component, preset, template, effect или script'), { status: 400 });
  if (!input.name || typeof input.name !== 'string') throw Object.assign(new Error('нужно название'), { status: 400 });
  if (['component', 'effect', 'script'].includes(input.kind) && !input.code) throw Object.assign(new Error('нужен code'), { status: 400 });
  if (input.kind === 'preset' && !input.preset) throw Object.assign(new Error('у пресета должен быть preset'), { status: 400 });
  if (input.kind === 'template' && !Array.isArray(input.clips)) throw Object.assign(new Error('у шаблона должен быть список clips'), { status: 400 });
  const now = Date.now();
  const existing = input.id ? readJson(path.join(LIBRARY_DIR, `${safeId(input.id)}.json`), null) : null;
  const item = {
    uses: 0,
    createdAt: now,
    ...(existing ?? {}),
    ...input,
    id: existing?.id ?? uid('lib'),
    name: input.name.slice(0, 80),
    description: String(input.description ?? existing?.description ?? '').slice(0, 400),
    tags: Array.isArray(input.tags) ? input.tags.map(String).slice(0, 12) : existing?.tags ?? [],
    updatedAt: now,
  };
  writeJson(path.join(LIBRARY_DIR, `${item.id}.json`), item);
  return item;
}

export function touchLibraryItem(id) {
  const file = path.join(LIBRARY_DIR, `${safeId(id)}.json`);
  const item = readJson(file, null);
  if (!item) return;
  item.uses = (item.uses ?? 0) + 1;
  writeJson(file, item);
}

export function deleteLibraryItem(id) {
  fs.rmSync(path.join(LIBRARY_DIR, `${safeId(id)}.json`), { force: true });
}
