// Вторая часть стартового набора: субтитры по речи, хромакей, заготовки популярных форматов роликов.

const speechCaptions = `const cache = new Map();
// слова собираются в фразы: не больше perLine слов, разрыв на паузе и в конце предложения
function phrases(json, per) {
  const key = per + '|' + json;
  let out = cache.get(key);
  if (out) return out;
  let words = [];
  try { words = JSON.parse(json).filter(w => Array.isArray(w) && w.length >= 3); } catch (e) { words = []; }
  out = [];
  let cur = [];
  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev && (cur.length >= per || w[0] - prev[1] > 0.6 || /[.!?…]$/.test(prev[2]))) { out.push(cur); cur = []; }
    cur.push(w);
  }
  if (cur.length) out.push(cur);
  if (cache.size > 30) cache.clear();
  cache.set(key, out);
  return out;
}
function render(ctx, t, p, W, H, dur, u) {
  const list = phrases(String(p.words), Math.max(1, Math.round(p.perLine)));
  let g = null;
  for (const ph of list) { if (ph[0][0] <= t + 0.05) g = ph; else break; }
  if (!g || t > g[g.length - 1][1] + p.hold) return;
  const size = H * 0.05 * p.size;
  ctx.font = '900 ' + size + 'px "Arial Black", "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  const gap = size * 0.34;
  const texts = g.map(w => p.upper ? String(w[2]).toUpperCase() : String(w[2]));
  const widths = texts.map(s => ctx.measureText(s).width);
  // раскладываем слова по строкам, чтобы фраза не вылезала за кадр
  const lines = [];
  let line = [], lw = 0;
  for (let i = 0; i < texts.length; i++) {
    const add = widths[i] + (line.length ? gap : 0);
    if (line.length && lw + add > W * 0.88) { lines.push({ idx: line, w: lw }); line = []; lw = 0; }
    lw += widths[i] + (line.length ? gap : 0);
    line.push(i);
  }
  if (line.length) lines.push({ idx: line, w: lw });
  const lineH = size * 1.25;
  const top = H * p.y - ((lines.length - 1) * lineH) / 2;
  ctx.globalAlpha = u.ease.outCubic(u.prog(t, g[0][0] - 0.06, g[0][0] + 0.1));
  lines.forEach((ln, li) => {
    let x = W / 2 - ln.w / 2;
    for (const i of ln.idx) {
      const w = g[i], next = g[i + 1];
      const active = t >= w[0] - 0.02 && t < (next ? next[0] : w[1] + p.hold);
      // произносимое слово чуть крупнее соседних, но не настолько, чтобы съесть пробел
      const pop = active ? 1 + 0.05 * u.ease.outBack(u.prog(t, w[0], w[0] + 0.12)) : 1;
      ctx.save();
      ctx.translate(x + widths[i] / 2, top + li * lineH);
      ctx.scale(pop, pop);
      ctx.lineWidth = size * 0.16;
      ctx.strokeStyle = p.stroke;
      ctx.strokeText(texts[i], 0, 0);
      ctx.fillStyle = active ? p.highlight : p.color;
      ctx.fillText(texts[i], 0, 0);
      ctx.restore();
      x += widths[i] + gap;
    }
  });
}`;

const chromaKey = `let buf = null;
function effect(ctx, src, t, p, W, H, dur, u) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  if (!buf || buf.width !== cw || buf.height !== ch) buf = new OffscreenCanvas(cw, ch);
  const x = buf.getContext('2d', { willReadFrequently: true });
  x.clearRect(0, 0, cw, ch);
  x.drawImage(src, 0, 0, cw, ch);
  const img = x.getImageData(0, 0, cw, ch);
  const d = img.data;
  const hex = String(p.color).replace('#', '').padEnd(6, '0');
  const kr = parseInt(hex.slice(0, 2), 16), kg = parseInt(hex.slice(2, 4), 16), kb = parseInt(hex.slice(4, 6), 16);
  // сравниваем не цвет целиком, а его оттенок (цветоразности): тени и блики на фоне тоже уходят
  const kcb = -0.169 * kr - 0.331 * kg + 0.5 * kb, kcr = 0.5 * kr - 0.419 * kg - 0.081 * kb;
  const tol = p.tolerance * 180, soft = Math.max(1, p.softness * 120);
  const greenKey = kg >= kr && kg >= kb, blueKey = kb > kr && kb > kg;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const cb = -0.169 * r - 0.331 * g + 0.5 * b, cr = 0.5 * r - 0.419 * g - 0.081 * b;
    const a = (Math.hypot(cb - kcb, cr - kcr) - tol) / soft;
    if (a < 1) d[i + 3] = a <= 0 ? 0 : d[i + 3] * a;
    // убираем цветной ореол на краях
    if (p.spill) {
      if (greenKey) d[i + 1] = Math.min(g, Math.max(r, b) + 12);
      else if (blueKey) d[i + 2] = Math.min(b, Math.max(r, g) + 12);
    }
  }
  x.putImageData(img, 0, 0);
  ctx.drawImage(buf, 0, 0, W, H);
}`;

const rankCard = `function render(ctx, t, p, W, H, dur, u) {
  const show = u.ease.outCubic(u.prog(t, 0, 0.45));
  const hide = u.ease.inCubic(u.prog(t, dur - 0.3, dur));
  const k = show * (1 - hide);
  if (k <= 0) return;
  const s = Math.min(W, H) * 0.001 * p.size;
  const cy = H * p.y;
  const num = String(Math.round(p.rank));
  ctx.textBaseline = 'middle';
  // крупный номер места: вылетает слева с отскоком
  const numSize = 230 * s;
  ctx.font = '900 ' + numSize + 'px "Arial Black", "Segoe UI", sans-serif';
  const nw = ctx.measureText(num).width;
  const nx = W * 0.07 - (1 - u.ease.outBack(u.prog(t, 0, 0.5))) * (nw + W * 0.1);
  ctx.globalAlpha = k;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 18 * s;
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.textAlign = 'left';
  ctx.strokeText(num, nx, cy);
  ctx.fillStyle = p.accent;
  ctx.fillText(num, nx, cy);
  // название и пояснение
  const tx = W * 0.07 + nw + 36 * s;
  const maxW = W * 0.93 - tx;
  const reveal = u.ease.outCubic(u.prog(t, 0.18, 0.6));
  ctx.globalAlpha = k * reveal;
  ctx.font = '800 ' + 74 * s + 'px "Segoe UI", sans-serif';
  const lines = u.wrap(ctx, p.title, maxW).slice(0, 2);
  const lh = 86 * s;
  const blockH = lines.length * lh + (p.subtitle ? 52 * s : 0);
  let y = cy - blockH / 2 + lh / 2 + (1 - reveal) * 24 * s;
  ctx.lineWidth = 10 * s;
  for (const line of lines) {
    ctx.strokeText(line, tx, y);
    ctx.fillStyle = p.color;
    ctx.fillText(line, tx, y);
    y += lh;
  }
  if (p.subtitle) {
    ctx.font = '600 ' + 40 * s + 'px "Segoe UI", sans-serif';
    ctx.lineWidth = 7 * s;
    ctx.strokeText(p.subtitle, tx, y - lh / 2 + 30 * s);
    ctx.fillStyle = p.accent;
    ctx.fillText(p.subtitle, tx, y - lh / 2 + 30 * s);
  }
}`;

const splitLabels = `function render(ctx, t, p, W, H, dur, u) {
  const k = u.ease.outCubic(u.prog(t, 0, 0.4)) * (1 - u.ease.inCubic(u.prog(t, dur - 0.3, dur)));
  if (k <= 0) return;
  const s = Math.min(W, H) * 0.001;
  const stacked = p.stacked;
  // разделительная линия растёт из центра
  ctx.fillStyle = p.accent;
  const thick = 8 * s;
  if (stacked) ctx.fillRect(W / 2 - (W / 2) * k, H / 2 - thick / 2, W * k, thick);
  else ctx.fillRect(W / 2 - thick / 2, H / 2 - (H / 2) * k, thick, H * k);
  const tag = (text, cx, cy) => {
    if (!text) return;
    ctx.font = '800 ' + 46 * s + 'px "Segoe UI", sans-serif';
    const w = ctx.measureText(text).width + 44 * s, h = 76 * s;
    ctx.globalAlpha = k;
    ctx.fillStyle = p.bg;
    u.roundRect(ctx, cx - w / 2, cy - h / 2, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = p.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 2 * s);
  };
  if (stacked) {
    tag(p.first, W / 2, H * 0.07);
    tag(p.second, W / 2, H * 0.57);
  } else {
    tag(p.first, W * 0.25, H * 0.09);
    tag(p.second, W * 0.75, H * 0.09);
  }
}`;

const topN = `function run(project, p, u) {
  const titles = String(p.titles).split('\\n').map(s => s.trim()).filter(Boolean);
  if (!titles.length) return [];
  const n = titles.length;
  const start = project.playhead || 0;
  const ops = titles.map((title, i) => ({
    op: 'add_from_library', libId: 'lib_rankcard',
    start: start + i * p.perItem, duration: p.perItem,
    // по умолчанию идём от последнего места к первому — так держится интрига
    values: { rank: p.countdown ? n - i : i + 1, title },
  }));
  ops.push({ op: 'add_from_library', libId: 'lib_progress', start, duration: n * p.perItem });
  return ops;
}`;

const beforeAfter = `function run(project, p, u) {
  const picked = project.clips.filter(c => project.selection.includes(c.id) && (c.type === 'video' || c.type === 'image'));
  if (picked.length !== 2) throw new Error('выделите два клипа: «до» и «после»');
  const [a, b] = picked.sort((x, y) => x.start - y.start);
  const stacked = project.height > project.width;
  const dur = Math.min(a.dur, b.dur);
  // каждый клип занимает половину кадра: берём середину исходника и сдвигаем в свою половину
  const half = stacked ? { crop: { l: 0, r: 0, t: 0.25, b: 0.25 } } : { crop: { l: 0.25, r: 0.25, t: 0, b: 0 } };
  const track = 't_ba' + Math.round(a.start * 1000);
  return [
    { op: 'add_track', kind: 'video', id: track },
    { op: 'update_clip', id: a.id, set: { ...half, fit: 'contain', scale: 1, x: stacked ? 0.5 : 0.25, y: stacked ? 0.25 : 0.5, duration: dur } },
    { op: 'update_clip', id: b.id, set: { ...half, fit: 'contain', scale: 1, x: stacked ? 0.5 : 0.75, y: stacked ? 0.75 : 0.5, trackId: track, start: a.start, duration: dur } },
    { op: 'add_from_library', libId: 'lib_splitlabels', start: a.start, duration: dur, values: { first: p.first, second: p.second, stacked } },
  ];
}`;

const reaction = `function run(project, p, u) {
  const c = project.clips.find(x => project.selection.includes(x.id) && (x.type === 'video' || x.type === 'image'));
  if (!c) throw new Error('выделите клип с реакцией (лицо, веб-камера)');
  const pos = { 'справа сверху': [1, 0], 'слева сверху': [0, 0], 'справа снизу': [1, 1], 'слева снизу': [0, 1] }[p.corner] || [1, 0];
  const s = p.size, m = 0.04;
  const track = 't_re' + Math.round(c.start * 1000);
  return [
    { op: 'add_track', kind: 'video', id: track },
    { op: 'update_clip', id: c.id, set: {
      trackId: track, fit: 'contain', scale: s,
      x: pos[0] ? 1 - m - s / 2 : m + s / 2,
      y: pos[1] ? 1 - m - s / 2 : m + s / 2,
      animIn: { type: 'pop', duration: 0.3 },
    } },
  ];
}`;

const beatFlash = `function run(project, p, u) {
  const marks = project.markers || [];
  if (!marks.length) throw new Error('на таймлайне нет меток ритма: выделите музыку и нажмите «Найти ритм»');
  const step = Math.max(1, Math.round(p.every));
  return marks.filter((_, i) => i % step === 0).map(t => ({
    op: 'add_from_library', libId: 'lib_flash',
    start: Math.max(0, t - 0.03), duration: p.duration,
    values: { color: p.color, strength: p.strength },
  }));
}`;

export const STARTER_LIBRARY_2 = [
  {
    id: 'lib_speechcaptions', kind: 'component', name: 'Субтитры по речи', duration: 5,
    description: 'Субтитры, которые идут точно за голосом: текущее слово подсвечивается. Создаются кнопкой «Субтитры по речи» из распознанной речи.',
    tags: ['субтитры', 'речь'],
    code: speechCaptions,
    params: [
      { key: 'words', label: 'Слова', type: 'words', default: '[[0,0.4,"Слова"],[0.4,0.8,"идут"],[0.8,1.2,"за"],[1.2,1.8,"голосом"]]' },
      { key: 'perLine', label: 'Слов на экране', type: 'number', default: 4, min: 1, max: 8, step: 1 },
      { key: 'color', label: 'Цвет', type: 'color', default: '#ffffff' },
      { key: 'highlight', label: 'Подсветка', type: 'color', default: '#38e8d4' },
      { key: 'stroke', label: 'Обводка', type: 'color', default: '#000000' },
      { key: 'upper', label: 'Заглавными', type: 'boolean', default: true },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.4, max: 3, step: 0.05 },
      { key: 'y', label: 'Высота', type: 'number', default: 0.74, min: 0, max: 1, step: 0.01 },
      { key: 'hold', label: 'Держать после фразы, с', type: 'number', default: 0.35, min: 0, max: 2, step: 0.05 },
    ],
  },
  {
    id: 'lib_chromakey', kind: 'effect', name: 'Хромакей',
    description: 'Убирает фон одного цвета (зелёный или синий экран), чтобы под клипом было видно нижние дорожки.',
    tags: ['эффект', 'фон'],
    code: chromaKey,
    params: [
      { key: 'color', label: 'Цвет фона', type: 'color', default: '#00d000' },
      { key: 'tolerance', label: 'Допуск', type: 'number', default: 0.3, min: 0.02, max: 1, step: 0.01 },
      { key: 'softness', label: 'Мягкость края', type: 'number', default: 0.15, min: 0, max: 1, step: 0.01 },
      { key: 'spill', label: 'Убрать ореол', type: 'boolean', default: true },
    ],
  },
  {
    id: 'lib_rankcard', kind: 'component', name: 'Карточка топа', duration: 4,
    description: 'Крупный номер места и название рядом — для роликов «топ-10», подборок и рейтингов.',
    tags: ['топ', 'титр'],
    code: rankCard,
    params: [
      { key: 'rank', label: 'Место', type: 'number', default: 1, min: 1, max: 999, step: 1 },
      { key: 'title', label: 'Название', type: 'text', default: 'Название' },
      { key: 'subtitle', label: 'Пояснение', type: 'text', default: '' },
      { key: 'accent', label: 'Цвет номера', type: 'color', default: '#38e8d4' },
      { key: 'color', label: 'Цвет текста', type: 'color', default: '#ffffff' },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.4, max: 2.5, step: 0.05 },
      { key: 'y', label: 'Высота', type: 'number', default: 0.82, min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'lib_splitlabels', kind: 'component', name: 'Подписи «до / после»', duration: 5,
    description: 'Разделительная линия по центру кадра и две подписи-плашки для сравнения двух половин.',
    tags: ['сравнение'],
    code: splitLabels,
    params: [
      { key: 'first', label: 'Первая подпись', type: 'text', default: 'ДО' },
      { key: 'second', label: 'Вторая подпись', type: 'text', default: 'ПОСЛЕ' },
      { key: 'stacked', label: 'Половины друг над другом', type: 'boolean', default: false },
      { key: 'accent', label: 'Линия', type: 'color', default: '#38e8d4' },
      { key: 'bg', label: 'Плашка', type: 'color', default: '#06202a' },
      { key: 'color', label: 'Текст', type: 'color', default: '#ffffff' },
    ],
  },
  {
    id: 'lib_topn', kind: 'script', name: 'Заготовка «Топ»',
    description: 'Команда: по списку названий ставит карточки мест одну за другой с плейхеда и полосу прогресса. Видеоряд подкладывается на дорожку ниже.',
    tags: ['команда', 'топ', 'шаблон'],
    code: topN,
    params: [
      { key: 'titles', label: 'Названия, по одному в строке', type: 'text', default: 'Третье место\nВторое место\nПервое место' },
      { key: 'perItem', label: 'Секунд на место', type: 'number', default: 5, min: 1, max: 30, step: 0.5 },
      { key: 'countdown', label: 'Считать от последнего к первому', type: 'boolean', default: true },
    ],
  },
  {
    id: 'lib_beforeafter', kind: 'script', name: 'Сравнение «до / после»',
    description: 'Команда: два выделенных клипа ставятся рядом (в вертикальном кадре — друг над другом) с линией и подписями.',
    tags: ['команда', 'сравнение', 'шаблон'],
    code: beforeAfter,
    params: [
      { key: 'first', label: 'Первая подпись', type: 'text', default: 'ДО' },
      { key: 'second', label: 'Вторая подпись', type: 'text', default: 'ПОСЛЕ' },
    ],
  },
  {
    id: 'lib_reaction', kind: 'script', name: 'Реакция в углу',
    description: 'Команда: выделенный клип (лицо, веб-камера) уменьшается и уезжает в угол поверх основного видео.',
    tags: ['команда', 'реакция', 'шаблон'],
    code: reaction,
    params: [
      { key: 'corner', label: 'Угол', type: 'select', default: 'справа сверху', options: ['справа сверху', 'слева сверху', 'справа снизу', 'слева снизу'] },
      { key: 'size', label: 'Размер', type: 'number', default: 0.32, min: 0.15, max: 0.6, step: 0.01 },
    ],
  },
  {
    id: 'lib_beatflash', kind: 'script', name: 'Вспышки под ритм',
    description: 'Команда: ставит короткие вспышки на метки ритма. Сначала найдите ритм у музыкального клипа.',
    tags: ['команда', 'ритм'],
    code: beatFlash,
    params: [
      { key: 'every', label: 'Каждая N-я доля', type: 'number', default: 4, min: 1, max: 16, step: 1 },
      { key: 'duration', label: 'Длительность, с', type: 'number', default: 0.25, min: 0.08, max: 1, step: 0.01 },
      { key: 'strength', label: 'Сила', type: 'number', default: 0.6, min: 0.1, max: 1, step: 0.05 },
      { key: 'color', label: 'Цвет', type: 'color', default: '#ffffff' },
    ],
  },
];
