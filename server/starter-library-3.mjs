// Третья часть стартового набора: эффекты-«образы» и обработка картинки, оформление для роликов
// и команды для раскладки клипов в кадре.
// Эффект: function effect(ctx, src, t, p, W, H, dur, u) — src уже размером с кадр; t и dur идут
// от начала исходника, поэтому появление по t в эффектах не делаем.

// ---------- общие куски кода ----------

// буферы одного размера с кадром: создаются один раз и переиспользуются между кадрами
const layerKit = `const bufs = [];
function layer(i, w, h) {
  let c = bufs[i];
  if (!c || c.width !== w || c.height !== h) { c = new OffscreenCanvas(w, h); bufs[i] = c; }
  const x = c.getContext('2d');
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.globalAlpha = 1;
  x.globalCompositeOperation = 'source-over';
  x.filter = 'none';
  x.clearRect(0, 0, w, h);
  return x;
}
`;

// цвет параметра → [r, g, b]; понимает #rgb, #rrggbb и rgb()/rgba()
const colorKit = `function rgbOf(c) {
  const s = String(c || '').trim();
  if (s[0] === '#') {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const v = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
    if (v.every(x => x >= 0 && x <= 255)) return v;
  }
  const a = s.indexOf('('), b = s.indexOf(')');
  if (a > 0 && b > a) {
    const v = s.slice(a + 1, b).split(',').map(x => parseFloat(x));
    if (v.length >= 3 && v.slice(0, 3).every(x => isFinite(x))) return v.slice(0, 3).map(x => Math.round(Math.min(255, Math.max(0, x))));
  }
  return [255, 255, 255];
}
function rgba(c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
`;

// «образы»: слой цвета по форме клипа, карта градиента по яркости, виньетка
const lookKit = layerKit + `// слой одного цвета строго по форме картинки клипа
function solid(i, src, color, w, h) {
  const x = layer(i, w, h);
  x.drawImage(src, 0, 0, w, h);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = color;
  x.fillRect(0, 0, w, h);
  return x.canvas;
}
// карта градиента: тёмные места окрашиваются в dark, светлые — в light, середина — смесь
function gradientMap(src, dark, light, w, h) {
  const a = layer(0, w, h);
  a.filter = 'grayscale(1)';
  a.drawImage(src, 0, 0, w, h);
  a.filter = 'none';
  a.globalCompositeOperation = 'multiply';
  a.fillStyle = light;
  a.fillRect(0, 0, w, h);
  const b = layer(1, w, h);
  b.filter = 'grayscale(1) invert(1)';
  b.drawImage(src, 0, 0, w, h);
  b.filter = 'none';
  b.globalCompositeOperation = 'multiply';
  b.fillStyle = dark;
  b.fillRect(0, 0, w, h);
  a.globalCompositeOperation = 'lighter';
  a.drawImage(b.canvas, 0, 0);
  a.globalCompositeOperation = 'destination-in';
  a.drawImage(src, 0, 0, w, h);
  return a.canvas;
}
// затемнение краёв только там, где есть картинка
function vignette(ctx, w, h, alpha, rgb) {
  if (alpha <= 0) return;
  const r = Math.hypot(w, h) / 2;
  const g = ctx.createRadialGradient(w / 2, h / 2, r * 0.35, w / 2, h / 2, r);
  g.addColorStop(0, 'rgba(' + rgb + ',0)');
  g.addColorStop(1, 'rgba(' + rgb + ',' + alpha.toFixed(3) + ')');
  ctx.globalCompositeOperation = 'source-atop';
  ctx.globalAlpha = 1;
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}
`;

// размер картинки клипа при scale 1 в долях кадра — с учётом fit и обрезки
const naturalKit = `function natural(project, c, fit, crop) {
  const a = project.assets.find(x => x.id === c.asset) || {};
  const W = project.width, H = project.height;
  const cr = crop || c.crop || { l: 0, t: 0, r: 0, b: 0 };
  const aw = (a.w || W) * Math.max(0.05, 1 - cr.l - cr.r), ah = (a.h || H) * Math.max(0.05, 1 - cr.t - cr.b);
  const k = (fit || c.fit) === 'cover' ? Math.max(W / aw, H / ah) : Math.min(W / aw, H / ah);
  return { w: (aw * k) / W, h: (ah * k) / H };
}
function freeTrackId(project, base) {
  const used = new Set(project.tracks_top_to_bottom.map(t => t.id));
  let id = base, n = 1;
  while (used.has(id)) id = base + '_' + (++n);
  return id;
}
`;

// ---------- эффекты ----------

const filmGrain = `const N = 256;
const tiles = [];
// плитка шума; шесть штук хватает, чтобы зерно не повторялось на глаз
function tile(i, u) {
  if (tiles[i]) return tiles[i];
  const c = new OffscreenCanvas(N, N);
  const x = c.getContext('2d');
  const img = x.createImageData(N, N);
  const d = img.data;
  for (let j = 0, q = 0; j < d.length; j += 4, q++) {
    // сумма двух случайных: зёрна чаще около среднего серого, как у плёнки
    const v = 128 + (u.rand(i * 70001 + q) + u.rand(i * 90001 + q + 0.5) - 1) * 120;
    d[j] = d[j + 1] = d[j + 2] = v;
    d[j + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  tiles[i] = c;
  return c;
}
let buf = null;
function effect(ctx, src, t, p, W, H, dur, u) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  const s = u.clamp(p.strength, 0, 1);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(src, 0, 0, cw, ch);
  if (s > 0) {
    if (!buf || buf.width !== cw || buf.height !== ch) buf = new OffscreenCanvas(cw, ch);
    const x = buf.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalCompositeOperation = 'source-over';
    x.globalAlpha = 1;
    x.clearRect(0, 0, cw, ch);
    // зерно меняется 24 раза в секунду: номер кадра выбирает плитку и её сдвиг
    const f = Math.floor(t * 24);
    const g = tile(((f % 6) + 6) % 6, u);
    const px = Math.max(0.5, u.clamp(p.size, 0.3, 6) * Math.min(cw, ch) / 700);
    const T = Math.max(8, Math.round(N * px));
    const ox = Math.round(u.rand(f * 1.37 + 0.2) * T), oy = Math.round(u.rand(f * 2.11 + 5.3) * T);
    x.imageSmoothingEnabled = px > 1.2;
    for (let y = -oy; y < ch; y += T) for (let xx = -ox; xx < cw; xx += T) x.drawImage(g, xx, y, T, T);
    x.globalCompositeOperation = 'destination-in';
    x.drawImage(src, 0, 0, cw, ch);
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = s;
    ctx.drawImage(buf, 0, 0);
  }
  ctx.restore();
}`;

const glow = `function effect(ctx, src, t, p, W, H, dur, u) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  const s = u.clamp(p.strength, 0, 2);
  // порог: ниже него картинка не светится. brightness и contrast подобраны так, что порог уходит в чёрное, а белое остаётся белым
  const thr = u.clamp(p.threshold, 0, 0.9);
  const b = 1 / (1 + thr), c = 0.5 / (b - 0.5);
  const r = Math.max(0.5, u.clamp(p.radius, 0, 10) * Math.min(cw, ch) * 0.01);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(src, 0, 0, cw, ch);
  if (s > 0) {
    ctx.globalCompositeOperation = 'screen';
    // два слоя: плотное свечение у ярких мест и широкий мягкий ореол
    const pass = (radius, alpha) => {
      ctx.filter = 'brightness(' + b.toFixed(3) + ') contrast(' + c.toFixed(3) + ') saturate(1.25) blur(' + radius.toFixed(2) + 'px)';
      for (let a = alpha; a > 0.001; a -= 1) {
        ctx.globalAlpha = Math.min(1, a);
        ctx.drawImage(src, 0, 0, cw, ch);
      }
    };
    pass(r, s * 0.8);
    pass(r * 3, s * 0.6);
  }
  ctx.restore();
}`;

const vhs = layerKit + `function effect(ctx, src, t, p, W, H, dur, u) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  const s = u.clamp(p.strength, 0, 2), s1 = Math.min(1, s);
  const px = Math.min(cw, ch) / 1080; // «пиксель» кадра 1080p в пикселях холста
  const sx = src.width / cw, sy = src.height / ch;
  const f = Math.floor(t * 30);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // мыльная, перенасыщенная картинка кассеты
  ctx.filter = 'blur(' + (0.8 * px * s + 0.01).toFixed(2) + 'px) saturate(' + (1 + 0.25 * s).toFixed(2) + ') contrast(' + (1 + 0.06 * s).toFixed(2) + ')';
  ctx.drawImage(src, 0, 0, cw, ch);
  ctx.filter = 'none';
  // цвет «плывёт»: красная копия левее, синяя правее; «светлее из двух» оставляет только ореол
  const d = (2.5 + 4 * s) * px;
  ctx.globalCompositeOperation = 'lighten';
  ctx.globalAlpha = Math.min(1, 0.8 * s);
  for (const [color, dx] of [['#ff2a00', -d], ['#0048ff', d]]) {
    const x = layer(0, cw, ch);
    x.drawImage(src, dx, 0, cw, ch);
    x.globalCompositeOperation = 'multiply';
    x.fillStyle = color;
    x.fillRect(0, 0, cw, ch);
    x.globalCompositeOperation = 'destination-in';
    x.drawImage(src, dx, 0, cw, ch);
    ctx.drawImage(x.canvas, 0, 0);
  }
  // дальше рисуем только поверх картинки клипа
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-atop';
  // полоса помех ползёт сверху вниз: строки в ней сдвинуты, поверх — белые штрихи
  const bandH = ch * 0.06;
  const by = (((t * 0.21) % 1.25 + 1.25) % 1.25 - 0.12) * ch;
  if (by + bandH > 0 && by < ch) {
    const slices = 6;
    for (let i = 0; i < slices; i++) {
      const y0 = Math.max(0, by + (bandH * i) / slices), y1 = Math.min(ch, by + (bandH * (i + 1)) / slices + 1);
      if (y1 <= y0) continue;
      const shift = (u.rand(f * 3.7 + i * 1.9) - 0.5) * 40 * px * s;
      ctx.drawImage(src, 0, y0 * sy, src.width, (y1 - y0) * sy, shift, y0, cw, y1 - y0);
    }
    ctx.fillStyle = 'rgba(255,255,255,' + (0.35 * s1).toFixed(3) + ')';
    for (let i = 0; i < 14; i++) {
      const ly = by + u.rand(f * 5.1 + i * 2.3) * bandH;
      const lx = u.rand(f * 7.3 + i * 3.1) * cw;
      const lw = (0.05 + 0.25 * u.rand(f * 2.9 + i)) * cw;
      ctx.fillRect(lx, ly, lw, Math.max(1, 1.5 * px));
    }
  }
  // сбой головки внизу кадра
  const hs = Math.max(2, ch * 0.022);
  ctx.drawImage(src, 0, (ch - hs) * sy, src.width, hs * sy, (u.rand(f * 0.37) - 0.3) * 26 * px * s, ch - hs, cw, hs);
  // строки развёртки
  const gap = Math.max(2, Math.round(3 * px));
  ctx.fillStyle = 'rgba(0,0,0,' + (0.22 * s1).toFixed(3) + ')';
  ctx.beginPath();
  for (let y = 0; y < ch; y += gap) ctx.rect(0, y, cw, gap / 2);
  ctx.fill();
  ctx.restore();
}`;

const lookTealOrange = lookKit + `function effect(ctx, src, t, p, W, H, dur, u) {
  const w = ctx.canvas.width, h = ctx.canvas.height, s = u.clamp(p.strength, 0, 1);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'contrast(' + (1 + 0.14 * s).toFixed(3) + ') saturate(' + (1 + 0.12 * s).toFixed(3) + ')';
  ctx.drawImage(src, 0, 0, w, h);
  ctx.filter = 'none';
  if (s > 0) {
    // тени в бирюзу, света в оранжевый
    ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = s;
    ctx.drawImage(gradientMap(src, '#00606e', '#ff9a4a', w, h), 0, 0);
    ctx.globalAlpha = 0.3 * s;
    ctx.drawImage(gradientMap(src, '#004a5a', '#ffb070', w, h), 0, 0);
    vignette(ctx, w, h, 0.22 * s, '0,0,0');
  }
  ctx.restore();
}`;

const lookWarm = lookKit + `function effect(ctx, src, t, p, W, H, dur, u) {
  const w = ctx.canvas.width, h = ctx.canvas.height, s = u.clamp(p.strength, 0, 1);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'saturate(' + (1 + 0.12 * s).toFixed(3) + ') contrast(' + (1 + 0.05 * s).toFixed(3) + ') brightness(' + (1 + 0.03 * s).toFixed(3) + ')';
  ctx.drawImage(src, 0, 0, w, h);
  ctx.filter = 'none';
  if (s > 0) {
    // тёплые тени и золотистые света
    ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = s;
    ctx.drawImage(gradientMap(src, '#7a3c12', '#ffd59a', w, h), 0, 0);
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.32 * s;
    ctx.drawImage(solid(2, src, '#ffc488', w, h), 0, 0);
  }
  ctx.restore();
}`;

const lookCold = lookKit + `function effect(ctx, src, t, p, W, H, dur, u) {
  const w = ctx.canvas.width, h = ctx.canvas.height, s = u.clamp(p.strength, 0, 1);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'saturate(' + (1 - 0.15 * s).toFixed(3) + ') contrast(' + (1 + 0.08 * s).toFixed(3) + ') brightness(' + (1 + 0.02 * s).toFixed(3) + ')';
  ctx.drawImage(src, 0, 0, w, h);
  ctx.filter = 'none';
  if (s > 0) {
    // синие тени и стальные света
    ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = s;
    ctx.drawImage(gradientMap(src, '#062c52', '#d2ecff', w, h), 0, 0);
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.28 * s;
    ctx.drawImage(solid(2, src, '#9cc4ff', w, h), 0, 0);
  }
  ctx.restore();
}`;

const lookNoir = lookKit + `function effect(ctx, src, t, p, W, H, dur, u) {
  const w = ctx.canvas.width, h = ctx.canvas.height, s = u.clamp(p.strength, 0, 1.5);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'grayscale(' + Math.min(1, s * 1.5).toFixed(3) + ') contrast(' + (1 + 0.3 * s).toFixed(3) + ') brightness(' + (1 - 0.03 * s).toFixed(3) + ')';
  ctx.drawImage(src, 0, 0, w, h);
  ctx.filter = 'none';
  vignette(ctx, w, h, Math.min(0.85, 0.55 * s), '0,0,0');
  ctx.restore();
}`;

const lookVintage = lookKit + `function effect(ctx, src, t, p, W, H, dur, u) {
  const w = ctx.canvas.width, h = ctx.canvas.height, s = u.clamp(p.strength, 0, 1);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'sepia(' + (0.4 * s).toFixed(3) + ') saturate(' + (1 - 0.22 * s).toFixed(3) + ') contrast(' + (1 - 0.12 * s).toFixed(3) + ') brightness(' + (1 + 0.04 * s).toFixed(3) + ')';
  ctx.drawImage(src, 0, 0, w, h);
  ctx.filter = 'none';
  if (s > 0) {
    // приподнятый «выцветший» чёрный
    ctx.globalCompositeOperation = 'lighten';
    ctx.globalAlpha = s;
    ctx.drawImage(solid(2, src, '#3b2d22', w, h), 0, 0);
    // тёплый налёт
    ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = 0.45 * s;
    ctx.drawImage(solid(2, src, '#ffbf73', w, h), 0, 0);
    vignette(ctx, w, h, 0.42 * s, '45,25,8');
  }
  ctx.restore();
}`;

const censor = `let small = null;
function effect(ctx, src, t, p, W, H, dur, u) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  const sx = src.width / cw, sy = src.height / ch;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(src, 0, 0, cw, ch);
  // область: x, y — центр, ширина и высота — доли кадра; обрезаем по краям кадра
  const rw = u.clamp(p.width, 0.01, 1) * cw, rh = u.clamp(p.height, 0.01, 1) * ch;
  const cx = u.clamp(p.x, 0, 1) * cw, cy = u.clamp(p.y, 0, 1) * ch;
  const x0 = Math.max(0, cx - rw / 2), y0 = Math.max(0, cy - rh / 2);
  const x1 = Math.min(cw, cx + rw / 2), y1 = Math.min(ch, cy + rh / 2);
  if (x1 - x0 >= 1 && y1 - y0 >= 1) {
    const s = u.clamp(p.strength, 0.5, 20);
    ctx.beginPath();
    if (p.oval) ctx.ellipse(cx, cy, rw / 2, rh / 2, 0, 0, Math.PI * 2);
    else ctx.roundRect(x0, y0, x1 - x0, y1 - y0, Math.min(x1 - x0, y1 - y0) * 0.08);
    ctx.clip();
    if (p.mode === 'размытие') {
      const r = s * Math.min(cw, ch) * 0.006;
      ctx.filter = 'blur(' + r.toFixed(2) + 'px)';
      ctx.drawImage(src, 0, 0, cw, ch);
      ctx.drawImage(src, 0, 0, cw, ch);
    } else {
      const block = Math.max(2, s * Math.min(cw, ch) * 0.006);
      const nw = Math.max(1, Math.round((x1 - x0) / block)), nh = Math.max(1, Math.round((y1 - y0) / block));
      if (!small || small.width !== nw || small.height !== nh) small = new OffscreenCanvas(nw, nh);
      const x = small.getContext('2d');
      x.clearRect(0, 0, nw, nh);
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = 'medium';
      x.drawImage(src, x0 * sx, y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy, 0, 0, nw, nh);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, x0, y0, x1 - x0, y1 - y0);
    }
  }
  ctx.restore();
}`;

const spotlight = `function effect(ctx, src, t, p, W, H, dur, u) {
  ctx.save();
  ctx.drawImage(src, 0, 0, W, H);
  const m = Math.min(W, H);
  const r = Math.max(1, u.clamp(p.radius, 0.02, 1.5) * m);
  const soft = u.clamp(p.softness, 0, 1);
  const cx = u.clamp(p.x, 0, 1) * W, cy = u.clamp(p.y, 0, 1) * H;
  const inner = r * (1 - 0.85 * soft), outer = r * (1 + 0.5 * soft) + 1;
  const g = ctx.createRadialGradient(cx, cy, inner, cx, cy, outer);
  const d = u.clamp(p.darkness, 0, 1);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,' + d + ')');
  // source-atop: темним только саму картинку клипа, прозрачное остаётся прозрачным
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}`;

const mirror = `function effect(ctx, src, t, p, W, H, dur, u) {
  const sw = src.width, sh = src.height;
  const side = String(p.side);
  ctx.save();
  // рисуем выбранную половину на место и её отражение на другую сторону; шов — ровно по центру
  const half = (flip, sx, sy, sWid, sHei, dx, dy, dWid, dHei) => {
    ctx.save();
    if (flip === 'x') { ctx.translate(W, 0); ctx.scale(-1, 1); }
    if (flip === 'y') { ctx.translate(0, H); ctx.scale(1, -1); }
    ctx.drawImage(src, sx, sy, sWid, sHei, dx, dy, dWid, dHei);
    ctx.restore();
  };
  if (side === 'правая') {
    half('', sw / 2, 0, sw / 2, sh, W / 2, 0, W / 2, H);
    half('x', sw / 2, 0, sw / 2, sh, W / 2, 0, W / 2, H);
  } else if (side === 'верхняя') {
    half('', 0, 0, sw, sh / 2, 0, 0, W, H / 2);
    half('y', 0, 0, sw, sh / 2, 0, 0, W, H / 2);
  } else if (side === 'нижняя') {
    half('', 0, sh / 2, sw, sh / 2, 0, H / 2, W, H / 2);
    half('y', 0, sh / 2, sw, sh / 2, 0, H / 2, W, H / 2);
  } else {
    half('', 0, 0, sw / 2, sh, 0, 0, W / 2, H);
    half('x', 0, 0, sw / 2, sh, 0, 0, W / 2, H);
  }
  ctx.restore();
}`;

const lightLeak = colorKit + `let buf = null;
function effect(ctx, src, t, p, W, H, dur, u) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(src, 0, 0, cw, ch);
  const s = u.clamp(p.strength, 0, 1);
  if (s > 0) {
    if (!buf || buf.width !== cw || buf.height !== ch) buf = new OffscreenCanvas(cw, ch);
    const x = buf.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1;
    x.globalCompositeOperation = 'source-over';
    x.clearRect(0, 0, cw, ch);
    x.globalCompositeOperation = 'lighter';
    const col = rgbOf(p.color);
    const hot = col.map(v => Math.round(v + (255 - v) * 0.75)); // раскалённая середина
    const m = Math.max(cw, ch);
    const sp = u.clamp(p.speed, 0, 5);
    // три вытянутых пятна света проплывают через кадр слева направо, каждое со своей фазой
    for (let i = 0; i < 3; i++) {
      const ph = t * sp * 0.09 + i * 0.37 + 0.15;
      const cyc = Math.floor(ph), f = ph - cyc;
      const bx = u.lerp(-0.4, 1.4, f) * cw;
      const by = (0.15 + 0.7 * u.rand(cyc * 5.3 + i * 11.7)) * ch;
      const rr = m * (0.32 + 0.28 * u.rand(cyc * 7.1 + i * 3.3));
      const a = Math.sin(f * Math.PI) * (0.55 + 0.45 * u.noise(t * 1.3 + i * 10));
      if (a <= 0.01) continue;
      x.save();
      x.translate(bx, by);
      x.rotate((u.rand(cyc * 3.9 + i) - 0.5) * 0.9);
      x.scale(0.5, 1.3);
      const g = x.createRadialGradient(0, 0, 0, 0, 0, rr);
      g.addColorStop(0, rgba(hot, a.toFixed(3)));
      g.addColorStop(0.3, rgba(col, (a * 0.85).toFixed(3)));
      g.addColorStop(1, rgba(col, 0));
      x.fillStyle = g;
      x.fillRect(-rr, -rr, rr * 2, rr * 2);
      x.restore();
    }
    // тёплое свечение с края кадра, медленно дышит
    const edge = 0.35 + 0.35 * u.noise(t * 0.7 * Math.max(0.2, sp) + 50);
    const eg = x.createLinearGradient(0, 0, cw * 0.45, 0);
    eg.addColorStop(0, rgba(col, (edge * 0.8).toFixed(3)));
    eg.addColorStop(1, rgba(col, 0));
    x.fillStyle = eg;
    x.fillRect(0, 0, cw, ch);
    x.globalCompositeOperation = 'destination-in';
    x.drawImage(src, 0, 0, cw, ch);
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = s;
    ctx.drawImage(buf, 0, 0);
  }
  ctx.restore();
}`;

// ---------- элементы ----------

const letterbox = `function render(ctx, t, p, W, H, dur, u) {
  const inT = Math.min(0.8, dur * 0.3), outT = Math.min(0.6, dur * 0.25);
  const k = u.ease.inOutCubic(u.prog(t, 0, inT)) * (1 - u.ease.inOutCubic(u.prog(t, dur - outT, dur)));
  if (k <= 0) return;
  const h = H * u.clamp(p.size, 0, 0.45) * k;
  ctx.save();
  ctx.fillStyle = p.color;
  ctx.fillRect(0, 0, W, h);
  ctx.fillRect(0, H - h, W, h);
  ctx.restore();
}`;

const subscribe = `function cursorPath(ctx) {
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 0.8);
  ctx.lineTo(0.2, 0.62);
  ctx.lineTo(0.34, 0.94);
  ctx.lineTo(0.48, 0.88);
  ctx.lineTo(0.34, 0.57);
  ctx.lineTo(0.6, 0.57);
  ctx.closePath();
}
function bellPath(ctx) {
  ctx.beginPath();
  ctx.moveTo(-0.34, 0.26);
  ctx.bezierCurveTo(-0.26, 0.12, -0.3, -0.36, 0, -0.38);
  ctx.bezierCurveTo(0.3, -0.36, 0.26, 0.12, 0.34, 0.26);
  ctx.lineTo(0.4, 0.32);
  ctx.lineTo(-0.4, 0.32);
  ctx.closePath();
  ctx.moveTo(0.07, -0.42);
  ctx.arc(0, -0.42, 0.07, 0, Math.PI * 2);
}
function render(ctx, t, p, W, H, dur, u) {
  // короткий клип — всё происходит быстрее
  const f = u.clamp(dur / 4, 0.45, 1);
  const tClick = 1.3 * f, tBell = 2.05 * f, tOut = Math.min(0.4, dur * 0.15);
  const show = u.prog(t, 0, 0.45 * f);
  const hide = u.ease.inCubic(u.prog(t, dur - tOut, dur));
  if (show <= 0 || hide >= 1) return;
  const S = (Math.min(W, H) / 1080) * u.clamp(p.size, 0.3, 3);
  const k = ctx.canvas.width / W; // тени задаются в пикселях холста
  const before = String(p.text || '').toUpperCase();
  const after = String(p.done || p.text || '').toUpperCase();
  const fs = 46 * S;
  const font = '800 ' + fs + 'px "Segoe UI", Arial, sans-serif';
  ctx.font = font;
  const tw = Math.max(ctx.measureText(before).width, ctx.measureText(after).width);
  const bh = 112 * S, bw = tw + 110 * S, gap = 26 * S;
  const total = bw + gap + bh;
  const fit = Math.min(1, (W * 0.9) / total);
  const pop = u.ease.outBack(show) * (1 - 0.15 * hide);
  ctx.save();
  ctx.translate(W / 2, H * u.clamp(p.y, 0, 1));
  ctx.scale(fit * pop, fit * pop);
  ctx.globalAlpha = u.clamp(show * 2) * (1 - hide);
  const left = -total / 2;
  const clicked = t >= tClick;
  const shadow = (on) => {
    ctx.shadowColor = on ? 'rgba(0,0,0,0.35)' : 'transparent';
    ctx.shadowBlur = on ? 24 * S * fit * k : 0;
    ctx.shadowOffsetY = on ? 6 * S * fit * k : 0;
  };
  // кнопка: при нажатии чуть проседает, потом становится серой
  const press = Math.sin(u.prog(t, tClick - 0.1 * f, tClick + 0.12 * f) * Math.PI);
  ctx.save();
  ctx.translate(left + bw / 2, 0);
  ctx.scale(1 - 0.07 * press, 1 - 0.07 * press);
  shadow(true);
  ctx.fillStyle = clicked ? '#2b2b2b' : p.color;
  u.roundRect(ctx, -bw / 2, -bh / 2, bw, bh, bh / 2);
  ctx.fill();
  shadow(false);
  const wave = u.prog(t, tClick, tClick + 0.55 * f);
  if (wave > 0 && wave < 1) {
    ctx.save();
    u.roundRect(ctx, -bw / 2, -bh / 2, bw, bh, bh / 2);
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,' + (0.35 * (1 - wave)).toFixed(3) + ')';
    ctx.beginPath();
    ctx.arc(bw * 0.12, 0, bw * 0.75 * u.ease.outCubic(wave), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = clicked ? 'rgba(255,255,255,0.78)' : '#ffffff';
  ctx.fillText(clicked ? after : before, 0, fs * 0.04);
  ctx.restore();
  // колокольчик: после второго нажатия загорается и звенит
  const bx = left + bw + gap + bh / 2;
  const rung = t >= tBell;
  const bellPress = Math.sin(u.prog(t, tBell - 0.1 * f, tBell + 0.12 * f) * Math.PI);
  const ring = rung ? Math.sin((t - tBell) * 26) * 0.5 * Math.exp(-(t - tBell) * 2.6) : 0;
  ctx.save();
  ctx.translate(bx, 0);
  ctx.scale(1 - 0.08 * bellPress, 1 - 0.08 * bellPress);
  shadow(true);
  ctx.fillStyle = rung ? p.color : '#2b2b2b';
  ctx.beginPath();
  ctx.arc(0, 0, bh / 2, 0, Math.PI * 2);
  ctx.fill();
  shadow(false);
  if (rung && t - tBell < 1.2) {
    // дуги-«звон» по бокам
    const a = Math.exp(-(t - tBell) * 2.2);
    ctx.strokeStyle = 'rgba(255,255,255,' + (0.9 * a).toFixed(3) + ')';
    ctx.lineWidth = 6 * S;
    ctx.lineCap = 'round';
    for (const sgn of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(0, -bh * 0.05, bh * 0.66, (sgn < 0 ? Math.PI : 0) - 0.35, (sgn < 0 ? Math.PI : 0) + 0.35);
      ctx.stroke();
    }
  }
  ctx.translate(0, -bh * 0.2);
  ctx.rotate(ring);
  ctx.translate(0, bh * 0.2);
  ctx.scale(bh * 0.62, bh * 0.62);
  ctx.fillStyle = '#ffffff';
  bellPath(ctx);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(-ring * 0.25, 0.4, 0.09, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  // курсор: подъезжает к кнопке, жмёт, потом жмёт колокольчик и исчезает
  const e1 = u.ease.inOutCubic(u.prog(t, 0.45 * f, tClick - 0.12 * f));
  const e2 = u.ease.inOutCubic(u.prog(t, tClick + 0.2 * f, tBell - 0.12 * f));
  const p0x = left + total + 40 * S, p0y = bh * 1.7;
  const p1x = left + bw * 0.62, p1y = bh * 0.1;
  const p2x = bx + bh * 0.1, p2y = bh * 0.12;
  const cx = u.lerp(u.lerp(p0x, p1x, e1), p2x, e2);
  const cy = u.lerp(u.lerp(p0y, p1y, e1), p2y, e2);
  const ca = u.prog(t, 0.3 * f, 0.55 * f) * (1 - u.prog(t, tBell + 0.35 * f, tBell + 0.7 * f));
  if (ca > 0) {
    ctx.save();
    ctx.globalAlpha *= ca;
    ctx.translate(cx, cy);
    const cs = 66 * S * (1 - 0.18 * Math.max(press, bellPress));
    ctx.scale(cs, cs);
    cursorPath(ctx);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 0.05;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111111';
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}`;

const quote = `function render(ctx, t, p, W, H, dur, u) {
  const out = u.ease.inCubic(u.prog(t, dur - 0.45, dur));
  if (out >= 1) return;
  const S = (Math.min(W, H) / 1080) * u.clamp(p.size, 0.3, 3);
  const k = ctx.canvas.width / W;
  const serif = 'Georgia, "Times New Roman", serif';
  const maxW = Math.min(W * 0.84, 1400 * S);
  // подбираем размер, чтобы цитата уместилась по ширине и не заняла больше половины высоты
  let fs = 70 * S, lines = [];
  for (let i = 0; i < 16; i++) {
    ctx.font = 'italic ' + fs + 'px ' + serif;
    lines = u.wrap(ctx, String(p.text || ''), maxW);
    const widest = Math.max(0, ...lines.map(l => ctx.measureText(l).width));
    if (lines.length * fs * 1.32 <= H * 0.5 && widest <= maxW) break;
    fs *= 0.9;
  }
  const lh = fs * 1.32;
  const author = String(p.author || '').trim();
  let afs = Math.max(fs * 0.55, 20 * S);
  const markS = fs * 3;
  ctx.font = 'bold ' + markS + 'px ' + serif;
  const mm = ctx.measureText('“');
  const mAsc = mm.actualBoundingBoxAscent || markS * 0.7, mDesc = mm.actualBoundingBoxDescent || -markS * 0.4;
  const markH = Math.max(fs * 0.5, mAsc + mDesc);
  const blockH = markH + fs * 0.6 + lines.length * lh + (author ? lh * 0.35 + afs * 1.3 : 0);
  const cx = W / 2;
  let y = H * u.clamp(p.y, 0, 1) - blockH / 2;
  const rise = -out * fs * 0.4;
  ctx.save();
  if (p.shade > 0) {
    ctx.globalAlpha = u.clamp(p.shade) * u.prog(t, 0, 0.4) * (1 - out);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, W, H);
  }
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 14 * S * k;
  // большая кавычка
  const mk = u.ease.outBack(u.prog(t, 0.05, 0.5));
  if (mk > 0.001) {
    ctx.save();
    ctx.globalAlpha = u.prog(t, 0.05, 0.25) * (1 - out);
    ctx.translate(cx, y + markH / 2 + rise);
    ctx.scale(mk, mk);
    ctx.font = 'bold ' + markS + 'px ' + serif;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = p.color;
    ctx.fillText('“', 0, (mAsc - mDesc) / 2);
    ctx.restore();
  }
  y += markH + fs * 0.6;
  // строки цитаты выплывают по очереди
  ctx.font = 'italic ' + fs + 'px ' + serif;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = p.textColor;
  lines.forEach((line, i) => {
    const a = u.ease.outCubic(u.prog(t, 0.25 + i * 0.09, 0.75 + i * 0.09));
    ctx.globalAlpha = a * (1 - out);
    ctx.fillText(line, cx, y + lh * (i + 0.5) + (1 - a) * fs * 0.6 + rise);
  });
  y += lines.length * lh;
  if (author) {
    const a = u.ease.outCubic(u.prog(t, 0.45 + lines.length * 0.09, 0.95 + lines.length * 0.09));
    const label = '— ' + author;
    ctx.font = '600 ' + afs + 'px "Segoe UI", Arial, sans-serif';
    const aw = ctx.measureText(label).width;
    if (aw > maxW) { afs *= maxW / aw; ctx.font = '600 ' + afs + 'px "Segoe UI", Arial, sans-serif'; }
    ctx.globalAlpha = a * (1 - out);
    ctx.fillStyle = p.color;
    ctx.fillText(label, cx - (1 - a) * 40 * S, y + lh * 0.35 + afs * 0.65 + rise);
  }
  ctx.restore();
}`;

const countdown = `function render(ctx, t, p, W, H, dur, u) {
  const n = Math.max(1, Math.min(99, Math.round(Number(p.from) || 1)));
  // каждое число — секунда; если клип короче, отсчёт ускоряется и укладывается в клип
  const step = dur > 0 ? Math.min(1, dur / n) : 1;
  if (t < 0) return;
  const i = Math.floor(t / step);
  if (i >= n) return;
  const lt = t - i * step, q = lt / step;
  const num = String(n - i);
  const S = (Math.min(W, H) / 1080) * u.clamp(p.size, 0.3, 3);
  const R = 170 * S;
  const appear = u.ease.outBack(u.prog(t, 0, Math.min(0.35, step * 0.5)));
  const vanish = i === n - 1 ? u.ease.inCubic(u.prog(q, 0.72, 1)) : 0;
  const k = appear * (1 - vanish);
  if (k <= 0.001) return;
  ctx.save();
  ctx.translate(W / 2, H * u.clamp(p.y, 0, 1));
  ctx.scale(k, k);
  const base = u.clamp(k);
  ctx.globalAlpha = base;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.fill();
  // кольцо: дорожка и оставшаяся часть секунды
  const lw = 16 * S;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.beginPath();
  ctx.arc(0, 0, R - lw / 2, 0, Math.PI * 2);
  ctx.stroke();
  const left = 1 - q;
  if (left > 0.002) {
    ctx.strokeStyle = p.color;
    ctx.beginPath();
    ctx.arc(0, 0, R - lw / 2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left);
    ctx.stroke();
  }
  // волна на каждой смене числа
  const wave = u.prog(lt, 0, Math.min(0.6, step * 0.8));
  if (wave < 1) {
    ctx.globalAlpha = base * 0.5 * (1 - wave);
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 6 * S;
    ctx.beginPath();
    ctx.arc(0, 0, R * (1 + 0.35 * u.ease.outCubic(wave)), 0, Math.PI * 2);
    ctx.stroke();
  }
  // число
  let fs = R * 1.15;
  const font = s => '900 ' + s + 'px "Arial Black", "Segoe UI", sans-serif';
  ctx.font = font(fs);
  const w = ctx.measureText(num).width;
  if (w > R * 1.4) { fs *= (R * 1.4) / w; ctx.font = font(fs); }
  const m = ctx.measureText(num);
  const asc = m.actualBoundingBoxAscent || fs * 0.72, desc = m.actualBoundingBoxDescent || 0;
  const pop = 0.55 + 0.45 * u.ease.outBack(u.prog(lt, 0, Math.min(0.3, step * 0.4)));
  ctx.globalAlpha = base * (0.3 + 0.7 * u.prog(lt, 0, Math.min(0.12, step * 0.2)));
  ctx.scale(pop, pop);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = p.textColor;
  ctx.fillText(num, 0, (asc - desc) / 2);
  ctx.restore();
}`;

const callout = colorKit + `function render(ctx, t, p, W, H, dur, u) {
  const out = u.ease.inCubic(u.prog(t, dur - 0.35, dur));
  if (out >= 1) return;
  const S = (Math.min(W, H) / 1080) * u.clamp(p.size, 0.3, 3);
  const px = u.clamp(p.x, 0, 1) * W, py = u.clamp(p.y, 0, 1) * H;
  const circle = p.shape === 'кружок';
  const R = Math.max(10 * S, u.clamp(p.radius, 0.02, 0.5) * Math.min(W, H));
  const col = rgbOf(p.color);
  const light = col[0] * 0.299 + col[1] * 0.587 + col[2] * 0.114 > 150;
  // подпись-плашка
  const label = String(p.label || '').trim();
  const font = s => '800 ' + s + 'px "Segoe UI", Arial, sans-serif';
  const padX = 28 * S, maxTw = W * 0.8 - padX * 2;
  // длинная подпись переносится на вторую строку, а если и так не влезает — уменьшается
  let fs = 44 * S, lines = [];
  for (let i = 0; i < 16; i++) {
    ctx.font = font(fs);
    lines = label ? u.wrap(ctx, label, maxTw) : [];
    const widest = Math.max(0, ...lines.map(l => ctx.measureText(l).width));
    if (lines.length <= 2 && widest <= maxTw) break;
    fs *= 0.9;
  }
  ctx.font = font(fs);
  const tw = Math.max(0, ...lines.map(l => ctx.measureText(l).width));
  const lh = fs * 1.2;
  const bw = lines.length ? tw + padX * 2 : 0, bh = lines.length ? lines.length * lh + fs * 0.55 : 0;
  // плашку ставим со стороны центра кадра, чтобы она не ушла за край
  let dx = W / 2 - px, dy = H / 2 - py;
  const dl = Math.hypot(dx, dy);
  if (dl < 1) { dx = 0; dy = 1; } else { dx /= dl; dy /= dl; }
  const dist = (circle ? R * 1.2 + 24 * S : u.clamp(p.length, 0.05, 0.6) * Math.min(W, H)) + Math.abs(dx) * bw * 0.5 + Math.abs(dy) * bh * 0.5;
  const mg = 24 * S;
  const lx = u.clamp(px + dx * dist, mg + bw / 2, Math.max(mg + bw / 2, W - mg - bw / 2));
  const ly = u.clamp(py + dy * dist, mg + bh / 2, Math.max(mg + bh / 2, H - mg - bh / 2));
  ctx.save();
  ctx.globalAlpha = 1 - out;
  ctx.strokeStyle = p.color;
  ctx.fillStyle = p.color;
  ctx.lineWidth = 9 * S;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (circle) {
    // обводка «от руки»: виток чуть больше круга и слегка расходится
    const e = u.ease.outCubic(u.prog(t, 0.15, 0.75));
    if (e > 0) {
      const a0 = -2.4, span = Math.PI * 2 * 1.12 * e;
      const steps = Math.max(2, Math.ceil(96 * e));
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const a = a0 + (span * i) / steps;
        const grow = 1 + (0.07 * (a - a0)) / (Math.PI * 2);
        const x = px + Math.cos(a) * R * 1.08 * grow, y = py + Math.sin(a) * R * 0.94 * grow;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
  } else {
    // изогнутая стрелка от плашки к точке
    let vx = px - lx, vy = py - ly;
    const vl = Math.hypot(vx, vy);
    if (vl > 1) {
      vx /= vl; vy /= vl;
      const edge = Math.min(Math.abs(vx) > 1e-6 ? bw / 2 / Math.abs(vx) : Infinity, Math.abs(vy) > 1e-6 ? bh / 2 / Math.abs(vy) : Infinity);
      const ax = lx + vx * (edge + 14 * S), ay = ly + vy * (edge + 14 * S);
      const ex = px - vx * 18 * S, ey = py - vy * 18 * S;
      const len = Math.hypot(ex - ax, ey - ay);
      if (len > 20 * S && (ex - ax) * vx + (ey - ay) * vy > 0) {
        const bend = (vx * dy - vy * dx >= 0 ? 1 : -1) * 0.22 * len;
        const qx = (ax + ex) / 2 - vy * bend, qy = (ay + ey) / 2 + vx * bend;
        const e = u.ease.outCubic(u.prog(t, 0.2, 0.7));
        if (e > 0) {
          const at = s => [(1 - s) * (1 - s) * ax + 2 * (1 - s) * s * qx + s * s * ex, (1 - s) * (1 - s) * ay + 2 * (1 - s) * s * qy + s * s * ey];
          ctx.beginPath();
          const steps = 40;
          for (let i = 0; i <= steps; i++) {
            const pt = at((e * i) / steps);
            if (i) ctx.lineTo(pt[0], pt[1]); else ctx.moveTo(pt[0], pt[1]);
          }
          ctx.stroke();
          // наконечник по касательной
          const tip = at(e);
          let tx = 2 * (1 - e) * (qx - ax) + 2 * e * (ex - qx), ty = 2 * (1 - e) * (qy - ay) + 2 * e * (ey - qy);
          const tl = Math.hypot(tx, ty) || 1;
          tx /= tl; ty /= tl;
          const hs = 34 * S * Math.min(1, e * 3);
          ctx.beginPath();
          ctx.moveTo(tip[0] + tx * hs * 0.35, tip[1] + ty * hs * 0.35);
          ctx.lineTo(tip[0] - tx * hs + ty * hs * 0.62, tip[1] - ty * hs - tx * hs * 0.62);
          ctx.lineTo(tip[0] - tx * hs - ty * hs * 0.62, tip[1] - ty * hs + tx * hs * 0.62);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
    // пульсирующая точка, когда стрелка дошла
    const arrived = u.prog(t, 0.6, 0.75);
    if (arrived > 0) {
      const w = ((t - 0.6) % 1.2) / 1.2;
      ctx.globalAlpha = (1 - out) * 0.8 * (1 - w) * arrived;
      ctx.lineWidth = 5 * S;
      ctx.beginPath();
      ctx.arc(px, py, (10 + 34 * u.ease.outCubic(w)) * S, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = (1 - out) * arrived;
      ctx.beginPath();
      ctx.arc(px, py, 9 * S, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (lines.length) {
    const la = u.ease.outBack(u.prog(t, 0, 0.35));
    if (la > 0.001) {
      ctx.globalAlpha = (1 - out) * u.clamp(la);
      ctx.translate(lx, ly);
      ctx.scale(la, la);
      ctx.fillStyle = p.color;
      u.roundRect(ctx, -bw / 2, -bh / 2, bw, bh, bh * 0.3);
      ctx.fill();
      ctx.fillStyle = light ? '#111111' : '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = font(fs);
      lines.forEach((line, i) => ctx.fillText(line, 0, -bh / 2 + fs * 0.275 + lh * (i + 0.5) + fs * 0.04));
    }
  }
  ctx.restore();
}`;

const chapter = `// текст по центру с разрядкой между буквами
function spaced(ctx, text, x, y, spacing) {
  const chars = Array.from(text);
  const ws = chars.map(c => ctx.measureText(c).width);
  const total = ws.reduce((a, b) => a + b, 0) + spacing * Math.max(0, chars.length - 1);
  let cx = x - total / 2;
  ctx.textAlign = 'left';
  chars.forEach((c, i) => { ctx.fillText(c, cx, y); cx += ws[i] + spacing; });
}
function render(ctx, t, p, W, H, dur, u) {
  const out = u.ease.inCubic(u.prog(t, dur - 0.5, dur));
  if (out >= 1) return;
  const S = (Math.min(W, H) / 1080) * u.clamp(p.size, 0.3, 3);
  const cx = W / 2;
  const k = 1 - out;
  ctx.save();
  if (p.shade > 0) {
    ctx.globalAlpha = u.clamp(p.shade) * u.prog(t, 0, 0.5) * k;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, W, H);
  }
  const pre = String(p.prefix || '').toUpperCase();
  const numStr = String(Math.max(0, Math.round(Number(p.number) || 0))).padStart(2, '0');
  const pfs = 40 * S;
  const nfont = s => '900 ' + s + 'px "Arial Black", "Segoe UI", sans-serif';
  let nfs = 200 * S;
  ctx.font = nfont(nfs);
  const nw = ctx.measureText(numStr).width;
  if (nw > W * 0.8) { nfs *= (W * 0.8) / nw; ctx.font = nfont(nfs); }
  const nm = ctx.measureText(numStr);
  const nAsc = nm.actualBoundingBoxAscent || nfs * 0.72, nDesc = nm.actualBoundingBoxDescent || 0;
  const numH = nAsc + nDesc;
  // название: до трёх строк, уменьшается, если не помещается
  const maxW = W * 0.84;
  const tfont = s => '800 ' + s + 'px "Segoe UI", Arial, sans-serif';
  let tfs = 72 * S, lines = [];
  for (let i = 0; i < 14; i++) {
    ctx.font = tfont(tfs);
    lines = String(p.title || '').trim() ? u.wrap(ctx, String(p.title), maxW) : [];
    const widest = Math.max(0, ...lines.map(l => ctx.measureText(l).width));
    if (lines.length <= 3 && widest <= maxW) break;
    tfs *= 0.9;
  }
  const tlh = tfs * 1.18;
  const preH = pre ? pfs * 1.9 : 0;
  const lineGap = 34 * S, lineH = 6 * S;
  const totalH = preH + numH + lineGap + lineH + (lines.length ? lineGap * 1.2 + lines.length * tlh : 0);
  const rise = -out * 30 * S;
  let y = H * u.clamp(p.y, 0, 1) - totalH / 2 + rise;
  ctx.textBaseline = 'alphabetic';
  if (pre) {
    const a = u.ease.outCubic(u.prog(t, 0.1, 0.5));
    ctx.globalAlpha = a * k;
    ctx.font = '700 ' + pfs + 'px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = p.color;
    spaced(ctx, pre, cx, y + pfs * 0.9 + (1 - a) * 12 * S, pfs * (0.25 + 0.25 * a));
    y += preH;
  }
  // номер выезжает снизу из-под невидимой маски
  const ne = u.ease.outCubic(u.prog(t, 0.15, 0.7));
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, y - 6 * S, W, numH + 12 * S);
  ctx.clip();
  ctx.globalAlpha = k;
  ctx.font = nfont(nfs);
  ctx.textAlign = 'center';
  ctx.fillStyle = p.numberColor;
  ctx.fillText(numStr, cx, y + nAsc + (1 - ne) * (numH + 12 * S));
  ctx.restore();
  y += numH + lineGap;
  // линия растёт из центра
  const le = u.ease.outCubic(u.prog(t, 0.35, 0.9)) * (1 - out * 0.6);
  const lw = Math.min(W * 0.5, 360 * S) * le;
  ctx.globalAlpha = k;
  ctx.fillStyle = p.color;
  if (lw > 0.5) ctx.fillRect(cx - lw / 2, y, lw, lineH);
  y += lineH + lineGap * 1.2;
  ctx.font = tfont(tfs);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = p.textColor;
  lines.forEach((line, i) => {
    const a = u.ease.outCubic(u.prog(t, 0.5 + i * 0.1, 1 + i * 0.1));
    ctx.globalAlpha = a * k;
    ctx.fillText(line, cx, y + tlh * (i + 0.5) + (1 - a) * 24 * S);
  });
  ctx.restore();
}`;

const gradientBg = colorKit + `function render(ctx, t, p, W, H, dur, u) {
  const sp = u.clamp(p.speed, 0, 5);
  const ang = t * sp * 0.3 + 0.7;
  const R = Math.hypot(W, H) / 2;
  const ca = Math.cos(ang) * R, sa = Math.sin(ang) * R;
  ctx.save();
  const g = ctx.createLinearGradient(W / 2 - ca, H / 2 - sa, W / 2 + ca, H / 2 + sa);
  g.addColorStop(0, p.color1);
  g.addColorStop(1, p.color2);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // мягкие цветные пятна медленно плавают поверх
  const cols = [rgbOf(p.color3), rgbOf(p.color1), rgbOf(p.color2), rgbOf(p.color3)];
  const m = Math.max(W, H);
  for (let i = 0; i < 4; i++) {
    const x = W * (0.1 + 0.8 * u.noise(t * sp * 0.13 + i * 17.3));
    const y = H * (0.1 + 0.8 * u.noise(t * sp * 0.11 + i * 31.7 + 5));
    const r = m * (0.3 + 0.2 * u.noise(t * sp * 0.08 + i * 9.1));
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, rgba(cols[i], i === 0 || i === 3 ? 0.5 : 0.6));
    rg.addColorStop(1, rgba(cols[i], 0));
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
}`;

const particles = colorKit + `const sprites = new Map();
// одна заготовка на цвет: мягкая точка или «боке»-диск с ободком
function sprite(c, disc) {
  const key = c.join(',') + (disc ? 'd' : 'g');
  let s = sprites.get(key);
  if (s) return s;
  s = new OffscreenCanvas(128, 128);
  const x = s.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  if (disc) {
    g.addColorStop(0, rgba(c, 0.42));
    g.addColorStop(0.72, rgba(c, 0.38));
    g.addColorStop(0.86, rgba(c, 0.55));
    g.addColorStop(1, rgba(c, 0));
  } else {
    const hot = c.map(v => Math.round(v + (255 - v) * 0.6));
    g.addColorStop(0, rgba(hot, 1));
    g.addColorStop(0.18, rgba(c, 0.85));
    g.addColorStop(0.5, rgba(c, 0.22));
    g.addColorStop(1, rgba(c, 0));
  }
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  if (sprites.size > 24) sprites.clear();
  sprites.set(key, s);
  return s;
}
function render(ctx, t, p, W, H, dur, u) {
  const fade = u.prog(t, 0, 0.8) * (1 - u.prog(t, dur - 0.8, dur));
  if (fade <= 0) return;
  const n = Math.max(0, Math.min(400, Math.round(Number(p.count) || 0)));
  const m = Math.min(W, H);
  const sp = u.clamp(p.speed, 0, 5);
  const c = rgbOf(p.color);
  const dot = sprite(c, false), disc = sprite(c, true);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const r0 = u.rand(i * 1.73 + 0.1), r1 = u.rand(i * 2.91 + 3), r2 = u.rand(i * 4.37 + 7), r3 = u.rand(i * 5.13 + 11);
    const depth = 0.3 + 0.7 * r2; // ближние крупнее и быстрее
    const big = r3 > 0.8;
    const size = m * (big ? 0.03 + 0.05 * r2 : 0.006 + 0.016 * r3 * depth) * u.clamp(p.size, 0.2, 4);
    // частицы всплывают и плавно покачиваются; ушедшие вверх появляются снизу
    const yy = r1 - t * sp * 0.035 * (0.4 + depth);
    const y = (((yy % 1) + 1) % 1) * (H + size * 4) - size * 2;
    const x = r0 * W + Math.sin(t * sp * 0.6 * (0.5 + r2) + i * 2.1) * m * 0.025 * depth;
    const tw = 0.55 + 0.45 * Math.sin(t * (1 + r0 * 2.5) + i * 1.7);
    ctx.globalAlpha = fade * (big ? 0.5 : 0.9) * tw;
    ctx.drawImage(big ? disc : dot, x - size, y - size, size * 2, size * 2);
  }
  ctx.restore();
}`;

// ---------- команды ----------

const kenBurns = naturalKit + `function run(project, p, u) {
  const visual = c => c.type === 'video' || c.type === 'image';
  let list = project.clips.filter(c => project.selection.includes(c.id) && visual(c));
  if (!list.length) list = project.clips.filter(c => c.type === 'image');
  if (!list.length) throw new Error('выделите картинки или видео, на которые нужен наезд');
  const amount = u.clamp(Number(p.amount) || 0.15, 0.02, 0.6);
  // «вперемешку»: соседние клипы двигаются по-разному
  const mix = ['наезд', 'панорама вправо', 'отъезд', 'панорама влево', 'наезд', 'панорама вверх', 'отъезд', 'панорама вниз'];
  return list.sort((a, b) => a.start - b.start).map((c, i) => {
    let mode = p.direction === 'вперемешку' ? mix[i % mix.length] : String(p.direction);
    const base = c.scale === undefined ? 1 : c.scale;
    const x0 = c.x === undefined ? 0.5 : c.x, y0 = c.y === undefined ? 0.5 : c.y;
    const end = Math.max(0.1, c.dur);
    const big = base * (1 + amount);
    const n = natural(project, c);
    const kf = {};
    if (mode.indexOf('панорама') === 0) {
      const horiz = mode === 'панорама влево' || mode === 'панорама вправо';
      // насколько можно сдвинуть увеличенную картинку, чтобы не показался её край
      const room = Math.max(0, ((horiz ? n.w : n.h) * big - 1) / 2) * 0.92;
      if (room < 0.004) mode = 'наезд';
      else {
        // камера едет вправо — картинка уезжает влево
        const sign = mode === 'панорама вправо' || mode === 'панорама вниз' ? 1 : -1;
        const c0 = horiz ? x0 : y0;
        kf.scale = [{ t: 0, v: big, ease: 'linear' }, { t: end, v: big * (1 + amount * 0.2) }];
        kf[horiz ? 'x' : 'y'] = [{ t: 0, v: c0 + sign * room, ease: 'linear' }, { t: end, v: c0 - sign * room }];
      }
    }
    if (mode === 'наезд') kf.scale = [{ t: 0, v: base, ease: 'linear' }, { t: end, v: big }];
    if (mode === 'отъезд') kf.scale = [{ t: 0, v: big, ease: 'linear' }, { t: end, v: base }];
    return { op: 'update_clip', id: c.id, set: { keyframes: kf } };
  });
}`;

const splitScreen = naturalKit + `function run(project, p, u) {
  const visual = c => c.type === 'video' || c.type === 'image';
  const list = project.clips.filter(c => project.selection.includes(c.id) && visual(c)).sort((a, b) => a.start - b.start);
  if (list.length < 2 || list.length > 4) throw new Error('выделите от двух до четырёх видео или картинок');
  const W = project.width, H = project.height, n = list.length;
  let cols, rows;
  if (p.layout === 'в ряд') { cols = n; rows = 1; }
  else if (p.layout === 'друг над другом') { cols = 1; rows = n; }
  else if (p.layout === 'сетка' || n === 4) { cols = 2; rows = Math.ceil(n / 2); }
  else if (H > W) { cols = 1; rows = n; }
  else { cols = n; rows = 1; }
  const g = u.clamp(Number(p.gap) || 0, 0, 0.05) * Math.min(W, H);
  const cw = (W - g * (cols + 1)) / cols, ch = (H - g * (rows + 1)) / rows;
  const dur = Math.min(...list.map(c => c.dur));
  const start = list[0].start;
  const ops = [];
  list.forEach((c, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    let x = g + col * (cw + g), y = g + row * (ch + g), w = cw, h = ch;
    // нечётный последний клип в сетке занимает всю нижнюю строку
    if (cols === 2 && n % 2 === 1 && i === n - 1) { x = g; w = W - g * 2; }
    const a = project.assets.find(z => z.id === c.asset) || {};
    const A = (a.w && a.h) ? a.w / a.h : W / H, C = w / h;
    // обрезаем лишнее, чтобы картинка легла в ячейку без полос
    const crop = { l: 0, r: 0, t: 0, b: 0 };
    if (A > C) crop.l = crop.r = (1 - C / A) / 2; else crop.t = crop.b = (1 - A / C) / 2;
    const nat = natural(project, c, 'contain', crop);
    const set = {
      fit: 'contain', crop, scale: w / W / nat.w,
      x: (x + w / 2) / W, y: (y + h / 2) / H,
      keyframes: { x: null, y: null, scale: null },
      duration: dur,
    };
    if (i > 0) {
      const id = freeTrackId(project, 't_split' + i);
      ops.push({ op: 'add_track', kind: 'video', id });
      set.trackId = id;
      set.start = start;
      if (p.muteOthers && c.type === 'video') set.muted = true;
    }
    ops.push({ op: 'update_clip', id: c.id, set });
  });
  return ops;
}`;

const pip = naturalKit + `function run(project, p, u) {
  const c = project.clips.find(x => project.selection.includes(x.id) && (x.type === 'video' || x.type === 'image'));
  if (!c) throw new Error('выделите видео или картинку, которая пойдёт в окошко поверх основного видео');
  const W = project.width, H = project.height;
  const n = natural(project, c, 'contain');
  // ширина окошка — доля ширины кадра; слишком высокое окошко ограничиваем по высоте
  let s = u.clamp(Number(p.size) || 0.33, 0.1, 0.8) / n.w;
  if (n.h * s > 0.6) s = 0.6 / n.h;
  const pw = n.w * s * W, ph = n.h * s * H;
  const m = u.clamp(Number(p.margin) || 0, 0, 0.2) * Math.min(W, H);
  const pos = { 'справа снизу': [1, 1], 'справа сверху': [1, 0], 'слева снизу': [0, 1], 'слева сверху': [0, 0] }[p.corner] || [1, 1];
  const track = freeTrackId(project, 't_pip');
  const set = {
    trackId: track, fit: 'contain', scale: s,
    x: pos[0] ? (W - m - pw / 2) / W : (m + pw / 2) / W,
    y: pos[1] ? (H - m - ph / 2) / H : (m + ph / 2) / H,
    keyframes: { x: null, y: null, scale: null },
    animIn: { type: 'pop', duration: 0.35 },
    animOut: { type: 'fade', duration: 0.25 },
  };
  if (p.mute && c.type === 'video') set.muted = true;
  return [
    { op: 'add_track', kind: 'video', id: track },
    { op: 'update_clip', id: c.id, set },
  ];
}`;

const punchZoom = naturalKit + `function run(project, p, u) {
  const vt = project.tracks_top_to_bottom.filter(t => t.kind === 'video');
  if (!vt.length) throw new Error('в проекте нет видеодорожек');
  const main = vt[vt.length - 1].name;
  const clips = project.clips
    .filter(c => (c.type === 'video' || c.type === 'image') && c.track === main)
    .sort((a, b) => a.start - b.start);
  if (clips.length < 2) throw new Error('на основной дорожке меньше двух клипов — нечего чередовать');
  const big = 1 + u.clamp(Number(p.amount) || 0.12, 0.02, 0.5);
  const fy = u.clamp(Number(p.focus) || 0.5, 0.2, 0.8);
  const ops = [];
  let odd = false, prevEnd = -1;
  for (const c of clips) {
    // после паузы между клипами начинаем снова с общего плана
    if (Math.abs(c.start - prevEnd) > 0.05) odd = false;
    const s = odd ? big : 1;
    // наезд к точке на высоте focus, но так, чтобы не показался край картинки
    const nat = natural(project, c);
    const room = Math.max(0, (nat.h * s - 1) / 2);
    const y = 0.5 + u.clamp((fy - 0.5) * (1 - s), -room, room);
    const set = { scale: s, y };
    if (c.keyframes && (c.keyframes.scale || c.keyframes.y)) set.keyframes = { scale: null, y: null };
    ops.push({ op: 'update_clip', id: c.id, set });
    prevEnd = c.start + c.dur;
    odd = !odd;
  }
  return ops;
}`;

export const STARTER_LIBRARY_3 = [
  // ---------- эффекты ----------
  {
    id: 'lib_filmgrain', kind: 'effect', name: 'Плёночное зерно',
    description: 'Живое зерно, как на киноплёнке: меняется каждый кадр, сильнее всего заметно в полутонах.',
    tags: ['эффект', 'плёнка'],
    code: filmGrain,
    params: [
      { key: 'strength', label: 'Сила', type: 'number', default: 0.4, min: 0, max: 1, step: 0.05 },
      { key: 'size', label: 'Размер зерна', type: 'number', default: 1.2, min: 0.3, max: 6, step: 0.1 },
    ],
  },
  {
    id: 'lib_glow', kind: 'effect', name: 'Мягкое свечение',
    description: 'Яркие места кадра мягко светятся и расплываются ореолом — эффект «блум».',
    tags: ['эффект', 'свет'],
    code: glow,
    params: [
      { key: 'strength', label: 'Сила', type: 'number', default: 0.7, min: 0, max: 2, step: 0.05 },
      { key: 'radius', label: 'Радиус', type: 'number', default: 2, min: 0.2, max: 10, step: 0.1 },
      { key: 'threshold', label: 'Порог яркости', type: 'number', default: 0.55, min: 0, max: 0.9, step: 0.01 },
    ],
  },
  {
    id: 'lib_vhs', kind: 'effect', name: 'VHS-кассета',
    description: 'Старая видеокассета: строки развёртки, расплывшийся цвет, бегущая полоса помех и сбой внизу кадра.',
    tags: ['эффект', 'ретро', 'глитч'],
    code: vhs,
    params: [{ key: 'strength', label: 'Сила', type: 'number', default: 1, min: 0, max: 2, step: 0.05 }],
  },
  {
    id: 'lib_look_tealorange', kind: 'effect', name: 'Образ «Кино»',
    description: 'Голливудская цветокоррекция: бирюзовые тени, тёплые оранжевые света и кожа, чуть больше контраста.',
    tags: ['эффект', 'цвет', 'образ'],
    code: lookTealOrange,
    params: [{ key: 'strength', label: 'Сила', type: 'number', default: 0.8, min: 0, max: 1, step: 0.05 }],
  },
  {
    id: 'lib_look_warm', kind: 'effect', name: 'Тёплый образ',
    description: 'Тёплая цветокоррекция: золотистые света, мягкие коричневатые тени — как на закате.',
    tags: ['эффект', 'цвет', 'образ'],
    code: lookWarm,
    params: [{ key: 'strength', label: 'Сила', type: 'number', default: 0.7, min: 0, max: 1, step: 0.05 }],
  },
  {
    id: 'lib_look_cold', kind: 'effect', name: 'Холодный образ',
    description: 'Холодная цветокоррекция: синие тени, стальные света, чуть приглушённые цвета.',
    tags: ['эффект', 'цвет', 'образ'],
    code: lookCold,
    params: [{ key: 'strength', label: 'Сила', type: 'number', default: 0.7, min: 0, max: 1, step: 0.05 }],
  },
  {
    id: 'lib_look_noir', kind: 'effect', name: 'Нуар',
    description: 'Контрастное чёрно-белое изображение с тёмными краями кадра.',
    tags: ['эффект', 'цвет', 'образ'],
    code: lookNoir,
    params: [{ key: 'strength', label: 'Сила', type: 'number', default: 1, min: 0, max: 1.5, step: 0.05 }],
  },
  {
    id: 'lib_look_vintage', kind: 'effect', name: 'Винтаж',
    description: 'Выцветшее старое фото: приподнятый чёрный, тёплый налёт, мягкий контраст и затемнённые края.',
    tags: ['эффект', 'цвет', 'образ', 'ретро'],
    code: lookVintage,
    params: [{ key: 'strength', label: 'Сила', type: 'number', default: 0.8, min: 0, max: 1, step: 0.05 }],
  },
  {
    id: 'lib_censor', kind: 'effect', name: 'Скрыть область',
    description: 'Запикселивает или размывает часть кадра: лицо, номер машины, логотип. Положение и размер — доли кадра.',
    tags: ['эффект', 'цензура'],
    code: censor,
    params: [
      { key: 'mode', label: 'Как скрыть', type: 'select', default: 'пиксели', options: ['пиксели', 'размытие'] },
      { key: 'x', label: 'Центр по горизонтали', type: 'number', default: 0.5, min: 0, max: 1, step: 0.01 },
      { key: 'y', label: 'Центр по вертикали', type: 'number', default: 0.4, min: 0, max: 1, step: 0.01 },
      { key: 'width', label: 'Ширина', type: 'number', default: 0.25, min: 0.01, max: 1, step: 0.01 },
      { key: 'height', label: 'Высота', type: 'number', default: 0.25, min: 0.01, max: 1, step: 0.01 },
      { key: 'strength', label: 'Сила', type: 'number', default: 5, min: 0.5, max: 20, step: 0.5 },
      { key: 'oval', label: 'Овалом', type: 'boolean', default: false },
    ],
  },
  {
    id: 'lib_spotlight', kind: 'effect', name: 'Прожектор',
    description: 'Затемняет весь кадр, кроме круга, — чтобы привлечь внимание к одному месту.',
    tags: ['эффект', 'акцент'],
    code: spotlight,
    params: [
      { key: 'x', label: 'Центр по горизонтали', type: 'number', default: 0.5, min: 0, max: 1, step: 0.01 },
      { key: 'y', label: 'Центр по вертикали', type: 'number', default: 0.45, min: 0, max: 1, step: 0.01 },
      { key: 'radius', label: 'Радиус', type: 'number', default: 0.28, min: 0.02, max: 1.5, step: 0.01 },
      { key: 'darkness', label: 'Затемнение', type: 'number', default: 0.75, min: 0, max: 1, step: 0.05 },
      { key: 'softness', label: 'Мягкость края', type: 'number', default: 0.5, min: 0, max: 1, step: 0.05 },
    ],
  },
  {
    id: 'lib_mirror', kind: 'effect', name: 'Зеркало',
    description: 'Одна половина кадра отражается на другую — получается симметричная картинка.',
    tags: ['эффект', 'зеркало'],
    code: mirror,
    params: [
      { key: 'side', label: 'Какую половину оставить', type: 'select', default: 'левая', options: ['левая', 'правая', 'верхняя', 'нижняя'] },
    ],
  },
  {
    id: 'lib_lightleak', kind: 'effect', name: 'Засветка',
    description: 'Тёплые пятна света проплывают по кадру, как засветка на плёнке. Хорошо смотрится на склейках и в клипах.',
    tags: ['эффект', 'свет', 'плёнка'],
    code: lightLeak,
    params: [
      { key: 'strength', label: 'Сила', type: 'number', default: 0.7, min: 0, max: 1, step: 0.05 },
      { key: 'speed', label: 'Скорость', type: 'number', default: 1, min: 0, max: 5, step: 0.1 },
      { key: 'color', label: 'Цвет', type: 'color', default: '#ff7a2e' },
    ],
  },

  // ---------- элементы ----------
  {
    id: 'lib_letterbox', kind: 'component', name: 'Кинополосы', duration: 6,
    description: 'Чёрные полосы сверху и снизу, как в кино. Плавно въезжают в начале клипа и уезжают в конце.',
    tags: ['кино', 'рамка'],
    code: letterbox,
    params: [
      { key: 'size', label: 'Толщина', type: 'number', default: 0.12, min: 0.02, max: 0.4, step: 0.01 },
      { key: 'color', label: 'Цвет', type: 'color', default: '#000000' },
    ],
  },
  {
    id: 'lib_subscribe', kind: 'component', name: 'Кнопка «Подписаться»', duration: 4,
    description: 'Курсор нажимает кнопку подписки, она становится серой, затем нажимает колокольчик — тот звенит.',
    tags: ['призыв', 'кнопка'],
    code: subscribe,
    params: [
      { key: 'text', label: 'Текст', type: 'text', default: 'Подписаться' },
      { key: 'done', label: 'Текст после нажатия', type: 'text', default: 'Вы подписаны' },
      { key: 'color', label: 'Цвет кнопки', type: 'color', default: '#ff0033' },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.3, max: 3, step: 0.05 },
      { key: 'y', label: 'Высота', type: 'number', default: 0.8, min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'lib_quote', kind: 'component', name: 'Цитата', duration: 6,
    description: 'Большая кавычка, текст цитаты, выплывающий по строкам, и подпись автора. Фон слегка затемняется.',
    tags: ['титр', 'цитата'],
    code: quote,
    params: [
      { key: 'text', label: 'Текст', type: 'text', default: 'Простота — необходимое условие красоты.' },
      { key: 'author', label: 'Автор', type: 'text', default: 'Лев Толстой' },
      { key: 'color', label: 'Акцент', type: 'color', default: '#38e8d4' },
      { key: 'textColor', label: 'Цвет текста', type: 'color', default: '#ffffff' },
      { key: 'shade', label: 'Затемнение фона', type: 'number', default: 0.5, min: 0, max: 1, step: 0.05 },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.3, max: 3, step: 0.05 },
      { key: 'y', label: 'Высота', type: 'number', default: 0.5, min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'lib_countdown', kind: 'component', name: 'Обратный отсчёт', duration: 3,
    description: 'Крупные цифры внутри убывающего кольца: 3, 2, 1. Каждое число — секунда; если клип короче, отсчёт ускоряется.',
    tags: ['отсчёт', 'цифры'],
    code: countdown,
    params: [
      { key: 'from', label: 'С какого числа', type: 'number', default: 3, min: 1, max: 99, step: 1 },
      { key: 'color', label: 'Цвет кольца', type: 'color', default: '#38e8d4' },
      { key: 'textColor', label: 'Цвет цифр', type: 'color', default: '#ffffff' },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.3, max: 3, step: 0.05 },
      { key: 'y', label: 'Высота', type: 'number', default: 0.5, min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'lib_callout', kind: 'component', name: 'Указатель', duration: 4,
    description: 'Стрелка или обводка «от руки», которая показывает на место в кадре, и плашка с подписью.',
    tags: ['акцент', 'стрелка'],
    code: callout,
    params: [
      { key: 'shape', label: 'Вид', type: 'select', default: 'стрелка', options: ['стрелка', 'кружок'] },
      { key: 'label', label: 'Подпись', type: 'text', default: 'Смотрите сюда' },
      { key: 'x', label: 'Точка по горизонтали', type: 'number', default: 0.62, min: 0, max: 1, step: 0.01 },
      { key: 'y', label: 'Точка по вертикали', type: 'number', default: 0.42, min: 0, max: 1, step: 0.01 },
      { key: 'color', label: 'Цвет', type: 'color', default: '#ffd400' },
      { key: 'radius', label: 'Радиус кружка', type: 'number', default: 0.1, min: 0.02, max: 0.5, step: 0.01 },
      { key: 'length', label: 'Длина стрелки', type: 'number', default: 0.22, min: 0.05, max: 0.6, step: 0.01 },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.3, max: 3, step: 0.05 },
    ],
  },
  {
    id: 'lib_chapter', kind: 'component', name: 'Заставка главы', duration: 3,
    description: 'Номер и название главы по центру кадра: номер выезжает снизу, линия растёт, название проявляется.',
    tags: ['титр', 'глава'],
    code: chapter,
    params: [
      { key: 'number', label: 'Номер', type: 'number', default: 1, min: 0, max: 999, step: 1 },
      { key: 'title', label: 'Название', type: 'text', default: 'Название главы' },
      { key: 'prefix', label: 'Надпись над номером', type: 'text', default: 'Глава' },
      { key: 'color', label: 'Акцент', type: 'color', default: '#38e8d4' },
      { key: 'numberColor', label: 'Цвет номера', type: 'color', default: '#ffffff' },
      { key: 'textColor', label: 'Цвет названия', type: 'color', default: '#ffffff' },
      { key: 'shade', label: 'Затемнение фона', type: 'number', default: 0.55, min: 0, max: 1, step: 0.05 },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.3, max: 3, step: 0.05 },
      { key: 'y', label: 'Высота', type: 'number', default: 0.5, min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'lib_gradientbg', kind: 'component', name: 'Градиентный фон', duration: 8,
    description: 'Плавно переливающийся фон из двух цветов с медленно плывущими цветными пятнами. Ставится под текст и элементы.',
    tags: ['фон'],
    code: gradientBg,
    params: [
      { key: 'color1', label: 'Цвет 1', type: 'color', default: '#0b1e4a' },
      { key: 'color2', label: 'Цвет 2', type: 'color', default: '#0f7c8c' },
      { key: 'color3', label: 'Цвет пятен', type: 'color', default: '#7b3fe4' },
      { key: 'speed', label: 'Скорость', type: 'number', default: 1, min: 0, max: 5, step: 0.1 },
    ],
  },
  {
    id: 'lib_particles', kind: 'component', name: 'Частицы', duration: 8,
    description: 'Медленно всплывающие светящиеся точки и мягкие круги боке. Для фона, заставок и атмосферы.',
    tags: ['фон', 'частицы'],
    code: particles,
    params: [
      { key: 'count', label: 'Количество', type: 'number', default: 70, min: 0, max: 400, step: 1 },
      { key: 'color', label: 'Цвет', type: 'color', default: '#ffe2a8' },
      { key: 'speed', label: 'Скорость', type: 'number', default: 1, min: 0, max: 5, step: 0.1 },
      { key: 'size', label: 'Размер', type: 'number', default: 1, min: 0.2, max: 4, step: 0.05 },
    ],
  },

  // ---------- команды ----------
  {
    id: 'lib_kenburns', kind: 'script', name: 'Эффект Кена Бёрнса',
    description: 'Команда: выделенные картинки и видео медленно приближаются или плывут панорамой. Без выделения — все картинки проекта.',
    tags: ['команда', 'движение'],
    code: kenBurns,
    params: [
      { key: 'direction', label: 'Движение', type: 'select', default: 'вперемешку', options: ['вперемешку', 'наезд', 'отъезд', 'панорама влево', 'панорама вправо', 'панорама вверх', 'панорама вниз'] },
      { key: 'amount', label: 'Насколько увеличить', type: 'number', default: 0.15, min: 0.02, max: 0.6, step: 0.01 },
    ],
  },
  {
    id: 'lib_splitscreen', kind: 'script', name: 'Экран на части',
    description: 'Команда: 2–4 выделенных клипа одновременно в одном кадре — рядом, друг над другом или сеткой. Лишнее обрезается, чтобы не было полос.',
    tags: ['команда', 'раскладка', 'шаблон'],
    code: splitScreen,
    params: [
      { key: 'layout', label: 'Раскладка', type: 'select', default: 'авто', options: ['авто', 'в ряд', 'друг над другом', 'сетка'] },
      { key: 'gap', label: 'Рамка между частями', type: 'number', default: 0.006, min: 0, max: 0.05, step: 0.002 },
      { key: 'muteOthers', label: 'Звук только у первого', type: 'boolean', default: true },
    ],
  },
  {
    id: 'lib_pip', kind: 'script', name: 'Картинка в картинке',
    description: 'Команда: выделенный клип становится окошком в углу кадра поверх основного видео, с сохранением пропорций.',
    tags: ['команда', 'раскладка', 'шаблон'],
    code: pip,
    params: [
      { key: 'corner', label: 'Угол', type: 'select', default: 'справа снизу', options: ['справа снизу', 'справа сверху', 'слева снизу', 'слева сверху'] },
      { key: 'size', label: 'Ширина окошка', type: 'number', default: 0.33, min: 0.1, max: 0.8, step: 0.01 },
      { key: 'margin', label: 'Отступ от края', type: 'number', default: 0.04, min: 0, max: 0.2, step: 0.005 },
      { key: 'mute', label: 'Без звука', type: 'boolean', default: false },
    ],
  },
  {
    id: 'lib_punchzoom', kind: 'script', name: 'Наезд на склейках',
    description: 'Команда: клипы основной дорожки идут через один то обычным, то чуть приближенным планом — так склейки в «говорящей голове» не режут глаз.',
    tags: ['команда', 'движение', 'склейки'],
    code: punchZoom,
    params: [
      { key: 'amount', label: 'Насколько приблизить', type: 'number', default: 0.12, min: 0.02, max: 0.5, step: 0.01 },
      { key: 'focus', label: 'Точка наезда по высоте', type: 'number', default: 0.42, min: 0.2, max: 0.8, step: 0.01 },
    ],
  },
];
