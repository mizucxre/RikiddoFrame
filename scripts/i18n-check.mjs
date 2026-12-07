// Проверка переводов: какие строки интерфейса (tx('…')) ещё не переведены в src/i18n/en.ts.
//   node scripts/i18n-check.mjs            — показать непереведённые строки (JSON)
//   node scripts/i18n-check.mjs add.json   — дописать в словарь переводы из файла {"русская строка": "translation"}
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DICT = path.join(ROOT, 'src/i18n/en.ts');

const walk = (dir, out = []) => {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) {
      if (f !== 'i18n') walk(p, out);
    } else if (/\.(ts|tsx)$/.test(f)) out.push(p);
  }
  return out;
};

function readDict() {
  const src = fs.readFileSync(DICT, 'utf8');
  const body = src.slice(src.indexOf('{', src.indexOf('export const en')), src.lastIndexOf('}') + 1);
  // строки словаря — пары JSON-строк, разделённые запятыми
  return JSON.parse(body.replace(/,\s*}$/, '}'));
}

function writeDict(dict) {
  const body = Object.entries(dict).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join('\n');
  fs.writeFileSync(DICT, `// Английский словарь: русская строка из кода → перевод.\n// Новая строка в интерфейсе без перевода просто останется русской — допишите её сюда.\nexport const en: Record<string, string> = {\n${body}\n};\n`);
}

const dict = readDict();
if (process.argv[2]) {
  const add = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  let n = 0;
  for (const [k, v] of Object.entries(add)) {
    if (dict[k] !== v) n++;
    dict[k] = v;
  }
  writeDict(dict);
  console.log(`добавлено или обновлено: ${n}; всего строк: ${Object.keys(dict).length}`);
} else {
  const keys = new Set();
  const re = /(?<![\w.$])tx\(\s*'((?:[^'\\]|\\.)*)'/g;
  for (const file of walk(path.join(ROOT, 'src'))) {
    const src = fs.readFileSync(file, 'utf8');
    let m;
    while ((m = re.exec(src))) keys.add(JSON.parse(`"${m[1].replace(/\\'/g, "'").replace(/"/g, '\\"')}"`));
  }
  const missing = [...keys].filter((k) => !(k in dict) && /[А-Яа-яЁё]/.test(k));
  console.log(JSON.stringify(missing, null, 1));
  console.error(`строк в коде: ${keys.size}, без перевода: ${missing.length}`);
}
