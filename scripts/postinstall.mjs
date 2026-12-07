// После npm install убеждаемся, что скачаны исполняемые файлы Electron и ffmpeg.
// Новые версии npm не запускают установочные сценарии зависимостей без явного разрешения,
// поэтому делаем это сами — иначе редактор не запустится.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jobs = [
  { name: 'Electron', dir: 'node_modules/electron', check: 'dist/electron.exe', script: 'install.js' },
  { name: 'ffmpeg', dir: 'node_modules/ffmpeg-static', check: process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg', script: 'install.js' },
];

for (const job of jobs) {
  const dir = path.join(root, job.dir);
  if (!fs.existsSync(dir)) continue;
  const ready = process.platform === 'win32' || job.name !== 'Electron' ? fs.existsSync(path.join(dir, job.check)) : fs.existsSync(path.join(dir, 'dist'));
  if (ready) continue;
  console.log(`[RikiddoFrame] докачиваю ${job.name}…`);
  const r = spawnSync(process.execPath, [job.script], { cwd: dir, stdio: 'inherit' });
  if (r.status !== 0) console.warn(`[RikiddoFrame] не удалось скачать ${job.name}. Запустите вручную: node ${job.dir}/${job.script}`);
}
