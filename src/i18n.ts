// Языки интерфейса. Исходный язык — русский: строки в коде написаны по-русски и сами служат ключами,
// а для других языков есть словарь «русская строка → перевод». Язык выбирается при запуске;
// при смене интерфейс перезагружается, поэтому tx() — обычная функция без подписок.
import { en } from './i18n/en';
import { SERVER_PATTERNS } from './i18n/server';

export type Lang = 'ru' | 'en';
export const LANGS: { id: Lang; title: string }[] = [
  { id: 'ru', title: 'Русский' },
  { id: 'en', title: 'English' },
];
const DICTS: Record<Lang, Record<string, string> | null> = { ru: null, en };
const STORE_KEY = 'rikiddo.lang';

function detect(): Lang {
  try {
    const saved = localStorage.getItem(STORE_KEY);
    if (saved && saved in DICTS) return saved as Lang;
  } catch {
    /* хранилище недоступно — берём язык системы */
  }
  return /^(ru|be|kk|uk)\b/i.test(navigator.language || '') ? 'ru' : 'en';
}

export const lang: Lang = detect();
/** Для дат и чисел */
export const locale = lang === 'en' ? 'en-US' : 'ru-RU';
const dict = DICTS[lang];

const fill = (s: string, args: unknown[]) => (args.length ? s.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m)) : s);

/** Перевести строку интерфейса. В ключе могут быть места для значений: tx('Клипов: {0}', n). */
export function tx(key: string, ...args: unknown[]): string {
  return fill(dict?.[key] ?? key, args);
}

/**
 * Перевод с пояснением, когда одна русская строка значит разное: «Отменить» — это и Undo, и Cancel.
 * В словаре ищется «пояснение|строка», потом просто строка.
 */
export function txc(context: string, key: string, ...args: unknown[]): string {
  return fill(dict?.[`${context}|${key}`] ?? dict?.[key] ?? key, args);
}

let patterns: { re: RegExp; out: string }[] | null = null;
function serverPatterns() {
  if (patterns) return patterns;
  patterns = [];
  for (const key of SERVER_PATTERNS) {
    const out = dict?.[key];
    if (!out) continue;
    const src = key.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\d+\}/g, '([\\s\\S]*?)');
    patterns.push({ re: new RegExp(`^${src}$`), out });
  }
  // длинные шаблоны — первыми: они точнее
  patterns.sort((a, b) => b.re.source.length - a.re.source.length);
  return patterns;
}

/**
 * Перевести строку, которая пришла готовой: сообщение сервера, название из стартовой библиотеки.
 * Точное совпадение ищется в словаре; сообщения сервера с подставленными значениями
 * («голос «Дмитрий» ещё не скачан (85 МБ)») распознаются по шаблону. Незнакомое остаётся как есть.
 */
export function td(text: string | null | undefined, depth = 0): string {
  if (!text) return '';
  if (!dict) return text;
  const hit = dict[text];
  if (hit !== undefined) return hit;
  if (depth > 2 || !/[А-Яа-яЁё]/.test(text)) return text;
  for (const p of serverPatterns()) {
    const m = p.re.exec(text);
    if (m) return fill(p.out, m.slice(1).map((x) => td(x, depth + 1)));
  }
  return text;
}

/** Сменить язык: выбор запоминается, интерфейс перезагружается */
export function setLang(next: Lang) {
  try {
    localStorage.setItem(STORE_KEY, next);
  } catch {
    /* не страшно */
  }
  location.reload();
}
