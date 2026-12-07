// Стартовый набор библиотеки. Это же — образцы того, как пишутся элементы:
// function render(ctx, t, p, W, H, dur, u) — рисует один кадр, t в секундах от начала клипа.

const lowerThird = `function render(ctx, t, p, W, H, dur, u) {
  const show = u.ease.outCubic(u.prog(t, 0, 0.5));
  const hide = u.ease.inCubic(u.prog(t, dur - 0.4, dur));
  const k = show * (1 - hide);
  if (k <= 0) return;
  const size = H * 0.042 * p.size;
  const titleFont = '800 ' + size + 'px "Segoe UI", sans-serif';
  const subFont = '500 ' + size * 0.6 + 'px "Segoe UI", sans-serif';
  ctx.font = titleFont;
  const tw = ctx.measureText(p.title).width;
  ctx.font = subFont;
  const sw = p.subtitle ? ctx.measureText(p.subtitle).width : 0;
  const bar = size * 0.22, padX = size * 0.7, padY = size * 0.45;
  const w = Math.max(tw, sw) + padX * 2 + bar;
  const h = padY * 2 + size * (p.subtitle ? 1.95 : 1.1);
  const x = W * 0.06, y = H * p.y - h / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y - 4, w * k, h + 8);
  ctx.clip();
  ctx.fillStyle = p.bg;
  u.roundRect(ctx, x, y, w, h, size * 0.28);
  ctx.fill();
  ctx.fillStyle = p.accent;
  u.roundRect(ctx, x, y, bar, h, bar / 2);
  ctx.fill();
  ctx.globalAlpha = u.prog(t, 0.18, 0.6) * (1 - hide);
  ctx.textBaseline = 'top';
  ctx.fillStyle = p.color;
  ctx.font = titleFont;
  ctx.fillText(p.title, x + bar + padX, y + padY);
  if (p.subtitle) {
    ctx.globalAlpha *= 0.75;
    ctx.font = subFont;
    ctx.fillText(p.subtitle, x + bar + padX, y + padY + size * 1.2);
  }
  ctx.restore();
}`;

const progressBar = `function render(ctx, t, p, W, H, dur, u) {
  const k = u.clamp(t / dur);
  const h = H * 0.008 * p.thickness;
  const y = p.top ? 0 : H - h;
  ctx.fillStyle = p.track;
  ctx.fillRect(0, y, W, h);
  ctx.fillStyle = p.color;
  ctx.fillRect(0, y, W * k, h);
}`;

const counter = `function render(ctx, t, p, W, H, dur, u) {
  const k = u.ease.outExpo(u.prog(t, 0, Math.min(dur, p.time)));
  const value = u.lerp(p.from, p.to, k);
  const text = p.prefix + Math.round(value).toLocaleString('ru-RU') + p.suffix;
  const pop = 1 + 0.08 * Math.sin(u.prog(t, 0, 0.35) * Math.PI);
  const size = H * 0.12 * p.size * pop;
  ctx.globalAlpha = u.prog(t, 0, 0.2) * (1 - u.prog(t, dur - 0.3, dur));
  ctx.font = '900 ' + size + 'px "Arial Black", "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = size * 0.12;
  ctx.strokeStyle = p.stroke;
  ctx.strokeText(text, W / 2, H * p.y);
  ctx.fillStyle = p.color;
  ctx.fillText(text, W / 2, H * p.y);
  if (p.label) {
    ctx.font = '600 ' + size * 0.3 + 'px "Segoe UI", sans-serif';
    ctx.fillStyle = p.color;
    ctx.globalAlpha *= 0.85;
    ctx.fillText(p.label, W / 2, H * p.y + size * 0.78);
  }
}`;

const wordCaptions = `function render(ctx, t, p, W, H, dur, u) {
  const words = String(p.text).split(/\\s+/).filter(Boolean);
  if (!words.length) return;
  const per = dur / words.length;
  const idx = Math.min(words.length - 1, Math.floor(t / per));
  const n = Math.max(1, Math.round(p.perLine));
  const first = Math.floor(idx / n) * n;
  const group = words.slice(first, first + n);
  const size = H * 0.05 * p.size;
  const font = '900 ' + size + 'px "Arial Black", "Segoe UI", sans-serif';
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const gap = size * 0.28;
  const widths = group.map(w => ctx.measureText(p.upper ? w.toUpperCase() : w).width);
  const total = widths.reduce((a, b) => a + b, 0) + gap * (group.length - 1);
  const fit = Math.min(1, (W * 0.9) / total);
  let x = W / 2 - (total * fit) / 2;
  const y = H * p.y;
  group.forEach((raw, i) => {
    const word = p.upper ? raw.toUpperCase() : raw;
    const active = first + i === idx;
    const local = u.prog(t, (first + i) * per, (first + i) * per + 0.12);
    const s = fit * (active ? 1 + 0.12 * u.ease.outBack(local) : 1);
    const w = widths[i] * fit;
    ctx.save();
    ctx.translate(x + w / 2, y);
    ctx.scale(s / fit, s / fit);
    ctx.font = '900 ' + size * fit + 'px "Arial Black", "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = size * fit * 0.16;
    ctx.strokeStyle = p.stroke;
    ctx.strokeText(word, 0, 0);
    ctx.fillStyle = active ? p.highlight : p.color;
    ctx.fillText(word, 0, 0);
    ctx.restore();
    x += w + gap * fit;
  });
}`;

const flash = `function render(ctx, t, p, W, H, dur, u) {
  const k = u.clamp(t / dur);
  const a = k < 0.35 ? u.ease.outCubic(k / 0.35) : 1 - u.ease.inOutCubic((k - 0.35) / 0.65);
  ctx.globalAlpha = u.clamp(a) * p.strength;
  ctx.fillStyle = p.color;
  ctx.fillRect(0, 0, W, H);
}`;

const vignette = `function render(ctx, t, p, W, H, dur, u) {
  const r = Math.hypot(W, H) / 2;
  const g = ctx.createRadialGradient(W / 2, H / 2, r * p.inner, W / 2, H / 2, r);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, p.color);
  ctx.globalAlpha = p.strength;
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}`;

const rgbSplit = `function effect(ctx, src, t, p, W, H, dur, u) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  const live = p.jitter ? 0.35 + u.noise(t * 12) * 1.3 : 1;
  const d = p.amount * 0.004 * W * live;
  // каждый цветовой канал рисуем отдельным слоем со своим сдвигом и складываем
  const channel = (color, dx) => {
    const c = new OffscreenCanvas(cw, ch);
    const x = c.getContext('2d');
    x.drawImage(src, 0, 0, cw, ch);
    x.globalCompositeOperation = 'multiply';
    x.fillStyle = color;
    x.fillRect(0, 0, cw, ch);
    x.globalCompositeOperation = 'destination-in';
    x.drawImage(src, 0, 0, cw, ch);
    ctx.drawImage(c, dx, 0, W, H);
  };
  ctx.globalCompositeOperation = 'lighter';
  channel('#ff0000', -d);
  channel('#00ff00', 0);
  channel('#0000ff', d);
}`;

const shake = `function effect(ctx, src, t, p, W, H, dur, u) {
  const a = p.amount * 0.01;
  const dx = (u.noise(t * p.speed) - 0.5) * 2 * a * W;
  const dy = (u.noise(t * p.speed + 100) - 0.5) * 2 * a * H;
  const s = 1 + a * 2.2; // запас, чтобы при сдвиге не показывались края
  ctx.translate(W / 2 + dx, H / 2 + dy);
  ctx.scale(s, s);
  ctx.drawImage(src, -W / 2, -H / 2, W, H);
}`;

const flashOnCuts = `function run(project, p, u) {
  const names = project.tracks_top_to_bottom.filter(t => t.kind === 'video').map(t => t.name);
  const main = names[names.length - 1];
  const cuts = project.clips
    .filter(c => (c.type === 'video' || c.type === 'image') && c.track === main && c.start > 0.05)
    .map(c => c.start);
  return cuts.map(t => ({
    op: 'add_from_library', libId: 'lib_flash',
    start: Math.max(0, t - p.duration / 2), duration: p.duration,
    values: { color: p.color, strength: p.strength },
  }));
}`;

const zoomEveryClip = `function run(project, p, u) {
  return project.clips
    .filter(c => c.type === 'video' || c.type === 'image')
    .map(c => ({
      op: 'update_clip', id: c.id,
      set: { keyframes: { scale: [{ t: 0, v: 1, ease: 'linear' }, { t: c.dur, v: 1 + p.amount }] } },
    }));
}`;

export const STARTER_LIBRARY = [
  {
    id: 'lib_rgbsplit', kind: 'effect', name: 'Сдвиг каналов',
    description: 'Глитч: красный и синий каналы разъезжаются в стороны. С дрожанием — живой цифровой сбой.',
    tags: ['эффект', 'глитч'],
    code: rgbSplit,
    params: [
      { key: 'amount', label: 'Сила', type: 'number', default: 2, min: 0, max: 10, step: 0.1 },
      { key: 'jitter', label: 'Дрожание', type: 'boolean', default: true },
    ],
  },
  {
    id: 'lib_shake', kind: 'effect', name: 'Тряска камеры',
    description: 'Кадр мелко и плавно трясётся, как при съёмке с рук или ударе.',
    tags: ['эффект', 'движение'],
    code: shake,
    params: [
      { key: 'amount', label: 'Размах', type: 'number', default: 1.2, min: 0, max: 6, step: 0.1 },
      { key: 'speed', label: 'Скорость', type: 'number', default: 9, min: 1, max: 30, step: 0.5 },
    ],
  },
  {
    id: 'lib_flashcuts', kind: 'script', name: 'Вспышка на каждой склейке',
    description: 'Команда: ставит короткую вспышку поверх каждого стыка клипов на основной дорожке.',
    tags: ['команда', 'переход'],
    code: flashOnCuts,
    params: [
      { key: 'duration', label: 'Длительность, с', type: 'number', default: 0.3, min: 0.1, max: 1.5, step: 0.05 },
      { key: 'strength', label: 'Сила', type: 'number', default: 0.8, min: 0.1, max: 1, step: 0.05 },
      { key: 'color', label: 'Цвет', type: 'color', default: '#ffffff' },
    ],
  },
  {
    id: 'lib_zoomall', kind: 'script', name: 'Наезд на каждый клип',
    description: 'Команда: каждому видео и картинке добавляет медленное увеличение на всю длину клипа.',
    tags: ['команда', 'движение'],
    code: zoomEveryClip,
    params: [{ key: 'amount', label: 'Насколько увеличить', type: 'number', default: 0.1, min: 0.02, max: 0.5, step: 0.01 }],
  },
  {
    id: 'lib_lowerthird', kind: 'component', name: 'Плашка с подписью', duration: 4,
    description: 'Выезжающая плашка: заголовок и строка поменьше. Для имён, тем, подписей к кадру.',
    tags: ['титр', 'плашка'],
    code: lowerThird,
    params: [
      { key: 'title', label: 'Заголовок', type: 'text', default: 'Заголовок' },
      { key: 'subtitle', label: 'Подпись', type: 'text', default: 'Короткое пояснение' },
      { key: 'color', label: 'Цвет текста', type: 'color', default: '#ffffff' },
      { key: 'bg', label: 'Фон', type: 'color', default: '#06202a' },
      { key: 'accent', label: 'Акцент', type: 'color', default: '#38e8d4' },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.4, max: 3, step: 0.05 },
      { key: 'y', label: 'Высота', type: 'number', default: 0.8, min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'lib_wordcaptions', kind: 'component', name: 'Подписи по словам', duration: 4,
    description: 'Крупные субтитры: слова идут группами, текущее слово подсвечено. Слова делят длительность клипа поровну.',
    tags: ['субтитры', 'подписи'],
    code: wordCaptions,
    params: [
      { key: 'text', label: 'Текст', type: 'text', default: 'Здесь будут слова которые ты скажешь' },
      { key: 'perLine', label: 'Слов на экране', type: 'number', default: 3, min: 1, max: 6, step: 1 },
      { key: 'color', label: 'Цвет', type: 'color', default: '#ffffff' },
      { key: 'highlight', label: 'Подсветка', type: 'color', default: '#38e8d4' },
      { key: 'stroke', label: 'Обводка', type: 'color', default: '#000000' },
      { key: 'upper', label: 'Заглавными', type: 'boolean', default: true },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.4, max: 3, step: 0.05 },
      { key: 'y', label: 'Высота', type: 'number', default: 0.72, min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'lib_counter', kind: 'component', name: 'Счётчик', duration: 3,
    description: 'Число, которое быстро набегает от одного значения до другого. Для цифр, денег, подписчиков.',
    tags: ['цифры'],
    code: counter,
    params: [
      { key: 'from', label: 'От', type: 'number', default: 0, step: 1 },
      { key: 'to', label: 'До', type: 'number', default: 100000, step: 1 },
      { key: 'prefix', label: 'Перед числом', type: 'text', default: '' },
      { key: 'suffix', label: 'После числа', type: 'text', default: ' ₽' },
      { key: 'label', label: 'Подпись', type: 'text', default: '' },
      { key: 'time', label: 'Время набега, с', type: 'number', default: 1.6, min: 0.2, max: 10, step: 0.1 },
      { key: 'color', label: 'Цвет', type: 'color', default: '#ffffff' },
      { key: 'stroke', label: 'Обводка', type: 'color', default: '#000000' },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.3, max: 3, step: 0.05 },
      { key: 'y', label: 'Высота', type: 'number', default: 0.5, min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'lib_progress', kind: 'component', name: 'Полоса прогресса', duration: 10,
    description: 'Тонкая полоса, которая заполняется за время клипа. Растяните клип на всё видео.',
    tags: ['прогресс'],
    code: progressBar,
    params: [
      { key: 'color', label: 'Цвет', type: 'color', default: '#38e8d4' },
      { key: 'track', label: 'Подложка', type: 'color', default: 'rgba(255,255,255,0.18)' },
      { key: 'thickness', label: 'Толщина', type: 'number', default: 1, min: 0.3, max: 5, step: 0.1 },
      { key: 'top', label: 'Сверху', type: 'boolean', default: false },
    ],
  },
  {
    id: 'lib_flash', kind: 'component', name: 'Вспышка', duration: 0.4,
    description: 'Короткая вспышка на склейке. Ставится поверх стыка двух клипов.',
    tags: ['переход'],
    code: flash,
    params: [
      { key: 'color', label: 'Цвет', type: 'color', default: '#ffffff' },
      { key: 'strength', label: 'Сила', type: 'number', default: 0.9, min: 0, max: 1, step: 0.05 },
    ],
  },
  {
    id: 'lib_vignette', kind: 'component', name: 'Виньетка', duration: 5,
    description: 'Затемнение по краям кадра.',
    tags: ['эффект'],
    code: vignette,
    params: [
      { key: 'color', label: 'Цвет краёв', type: 'color', default: 'rgba(0,0,0,0.85)' },
      { key: 'inner', label: 'Светлая зона', type: 'number', default: 0.45, min: 0, max: 0.95, step: 0.01 },
      { key: 'strength', label: 'Сила', type: 'number', default: 1, min: 0, max: 1, step: 0.05 },
    ],
  },
  {
    id: 'lib_boldsubs', kind: 'preset', name: 'Жирные субтитры', appliesTo: ['text'],
    description: 'Стиль текста: плотный шрифт, чёрная обводка, появление «хлопком».',
    tags: ['текст', 'субтитры'],
    preset: {
      y: 0.74,
      animIn: { type: 'pop', duration: 0.18 },
      text: { font: 'Arial Black', size: 84, weight: 900, upper: true, color: '#ffffff', stroke: '#000000', strokeWidth: 8, shadowBlur: 0, shadowY: 0, bg: '' },
    },
  },
  {
    id: 'lib_slowzoom', kind: 'preset', name: 'Плавный наезд', appliesTo: ['video', 'image'],
    description: 'Медленное увеличение кадра за первые 5 секунд клипа.',
    tags: ['движение'],
    preset: { keyframes: { scale: [{ t: 0, v: 1, ease: 'inOut' }, { t: 5, v: 1.14 }] } },
  },
  {
    id: 'lib_cinema', kind: 'preset', name: 'Киноцвет', appliesTo: ['video', 'image'],
    description: 'Чуть больше контраста, приглушённые цвета, тёплый оттенок.',
    tags: ['цвет'],
    preset: { filters: { contrast: 1.12, saturate: 0.85, sepia: 0.14, brightness: 0.98 } },
  },
];
