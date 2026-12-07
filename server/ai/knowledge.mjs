// Справочник монтажа для AI: короткие практические заметки по темам. В системный промпт они не входят —
// AI открывает нужную тему инструментом guide только когда берётся за такую работу. Так знания не стоят токенов в каждом запросе.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'knowledge');

export function guideTopics() {
  try {
    return fs.readdirSync(DIR).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
  } catch {
    return [];
  }
}

export function readGuide(topic) {
  const name = String(topic ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const file = path.join(DIR, `${name}.md`);
  if (!name || !fs.existsSync(file)) return { isError: true, content: [{ type: 'text', text: `нет темы "${topic}". Темы: ${guideTopics().join(', ')}` }] };
  return { content: [{ type: 'text', text: fs.readFileSync(file, 'utf8') }] };
}
