import { pack, unpack, buildPuzzle, describe, DEFAULTS } from './segment.js';
import { Stroke, Reveal, makePaths, SCALE } from './painter.js';
import { Palette } from './palette.js';
import { namePalette, css } from './colors.js';
import { sound } from './sound.js';

const $ = (id) => document.getElementById(id);
const body = document.body, view = $('view'), canvas = $('canvas'), ctx = canvas.getContext('2d');
const brush = $('brush'), brushTip = brush.querySelector('.tip'), sheet = $('sheet'), setup = $('setup');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const EXAMPLE = { photo: 'assets/example.jpg', puzzle: 'assets/example.json' };
const STORE = 'paint-to-reveal';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);

// 整局游戏的状态
export const game = {
  puzzle: null, paths: null, names: [], photo: null, source: 'example', packed: null,
  filled: new Set(), order: [], left: [], color: 0, phase: 'loading', // loading | play | reveal | done
  strokes: [], paint: document.createElement('canvas'),
};
const setPhase = (p) => { game.phase = p; body.dataset.phase = p; };
let palette, photoAmount = 0, reveal, intro = 1, ripple = null, wiggle = null, dirty = true, round = 0;

// ---------- 存档 ----------

const store = {
  read() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } },
  write(patch) { try { localStorage.setItem(STORE, JSON.stringify({ ...this.read(), ...patch })); return true; } catch { return false; } },
};
const saveProgress = () => store.write({ order: game.order, color: game.color, id: game.puzzle.id });

// ---------- 出题 ----------

const STEPS = { 颜色: '正在看照片', 偏移: '正在把线条弄歪', 归色: '正在调颜料', 分块: '正在分格子', 描线: '正在描线稿' };

function askWorker(msg) {
  return new Promise((resolve, reject) => {
    // 有的环境不让开 Worker，那就在页面里直接算，只是会顿一下
    const here = () => setTimeout(() => {
      try { resolve(msg.packed ? describe(unpack(msg.packed)) : buildPuzzle(msg.image, msg.options)); } catch (e) { reject(e); }
    }, 60);
    let w;
    try { w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); } catch { return here(); }
    w.onmessage = ({ data }) => {
      if (data.step) return loading(STEPS[data.step]);
      w.terminate();
      if (data.error) reject(new Error(data.error)); else resolve(data.puzzle);
    };
    w.onerror = (e) => { e.preventDefault(); w.terminate(); here(); };
    w.postMessage(msg);
  });
}

const loadImage = (src) => new Promise((ok, no) => {
  const im = new Image();
  im.onload = () => ok(im);
  im.onerror = () => no(new Error('image'));
  im.src = src;
});

function toCanvas(im, longSide) {
  const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height, k = Math.min(1, longSide / Math.max(w, h));
  const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, 0, 0, c.width, c.height);
  return c;
}

function loading(text) {
  const l = $('loading');
  if (text) { l.hidden = false; l.style.opacity = 1; l.firstElementChild.textContent = text; } else {
    l.style.opacity = 0;
    setTimeout(() => { if (game.phase !== 'loading') l.hidden = true; }, 420);
  }
}

// source: 'example' 或照片的 data URL；packed: 已经算好的题
async function begin({ source, packed, options, order = [], color = 0 }) {
  const mine = ++round;
  setPhase('loading');
  body.classList.remove('done', 'busy');
  game.strokes = []; ripple = wiggle = null; photoAmount = 0;
  note('');
  loading('正在描线稿');
  const isExample = source === 'example';
  const photoReady = loadImage(isExample ? EXAMPLE.photo : source);
  photoReady.catch(() => {});
  let puzzle;
  if (packed) puzzle = await askWorker({ packed });
  else if (isExample && !options) puzzle = await askWorker({ packed: await (await fetch(EXAMPLE.puzzle)).json() });
  else {
    const c = toCanvas(await photoReady, 960);
    const image = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    puzzle = await askWorker({ image: { data: image.data, width: c.width, height: c.height }, options });
  }
  if (mine !== round) return;
  const custom = !isExample || !!options || !!packed;
  Object.assign(game, { puzzle, source, packed: custom ? packed || pack(puzzle) : null, paths: makePaths(puzzle), names: namePalette(puzzle.palette) });
  game.allLines = new Path2D();
  game.paths.lines.forEach((p) => game.allLines.addPath(p));
  photoReady.then((im) => { if (mine === round) game.photo = im; });
  game.paint.width = puzzle.width * SCALE; game.paint.height = puzzle.height * SCALE;

  const totals = puzzle.palette.map(() => 0);
  puzzle.regions.forEach((r) => totals[r.color]++);
  game.left = totals.slice();
  game.filled = new Set(); game.order = [];
  palette = new Palette($('palette'), { palette: puzzle.palette, names: game.names, totals }, (i) => { pick(i); dip(); });
  document.fonts?.load('20px WenKai', '0123456789').then(() => (dirty = true), () => {});

  layout(true);
  pick(clamp(color, 0, totals.length - 1), true);
  loading();
  const valid = order.filter((id, i) => puzzle.regions[id] && order.indexOf(id) === i);
  if (valid.length) {
    await repaint(valid, mine);
    if (mine !== round) return;
  } else {
    intro = calm.matches ? 1 : 0;
    game.introAt = performance.now();
  }
  if (!packed || !order.length) {
    const ok = store.write({ source, packed: game.packed, order: game.order, color: game.color, id: puzzle.id });
    if (!ok) store.write({ source: 'example', packed: null, order: [], color: 0 });
  }
  if (game.filled.size === puzzle.regions.length) {
    setPhase('done'); body.classList.add('done'); photoAmount = 1; note('原来是这张照片。'); layout(true);
    await photoReady;
  } else {
    setPhase('play');
    if (game.filled.size) progress(); else note('选一种颜料，点同号的格子。');
  }
  dirty = true;
}

// 不播动画，直接恢复之前画过的
async function repaint(ids, mine) {
  const { puzzle } = game;
  for (let i = 0; i < ids.length; i++) {
    const r = puzzle.regions[ids[i]];
    const s = new Stroke(r, puzzle, game.paths.regions[r.id], puzzle.palette[r.color], [r.x, r.y]);
    s.advance(1); commit(s);
    game.filled.add(r.id); game.order.push(r.id); game.left[r.color]--;
    if (i % 10 === 9) { await new Promise(requestAnimationFrame); if (mine !== round) return; }
  }
  game.left.forEach((n, c) => palette.setLeft(c, n));
  if (!game.left[game.color]) pick(nextColor(), true);
}

// ---------- 版面与镜头 ----------

const cam = { s: 1, x: 0, y: 0, fit: 1, w: 1, h: 1, dpr: 1 };
let glide = null;

function layout(reset, again = 0) {
  const { puzzle } = game;
  if (!puzzle) return;
  const tall = matchMedia('(max-aspect-ratio: 1/1), (max-width: 760px)').matches;
  palette?.layout(tall ? 'wide' : 'tall');
  const table = $('table'), cs = getComputedStyle(table), ss = getComputedStyle(sheet), foot = sheet.querySelector('footer');
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const sheetX = parseFloat(ss.paddingLeft) + parseFloat(ss.paddingRight), footH = foot.offsetHeight, sheetY = parseFloat(ss.paddingTop) + footH;
  const { width: W, height: H } = puzzle;
  let w, h;
  if (tall) {
    const tools = document.querySelector('.tools').offsetHeight, pal = $('palette').offsetHeight;
    w = innerWidth - padX - sheetX;
    h = Math.max(160, innerHeight - padY - tools - pal - 2 * parseFloat(cs.rowGap) - sheetY);
    if (w * (H / W) > h) w = Math.min(w, h * (W / H) * 1.5); // 很高的照片
    h = Math.min(h, Math.max(w * 1.32, w * (H / W)));
    if (body.classList.contains('done')) h = Math.min(h, w * (H / W)); // 画完了，画纸收成照片大小
  } else {
    const side = clamp(innerWidth * 0.23, 200, 330) + parseFloat(cs.columnGap);
    const k = Math.min((innerWidth - padX - sheetX - side) / W, (innerHeight - padY - sheetY - 14) / H);
    w = W * k; h = H * k;
  }
  view.style.width = `${Math.floor(w)}px`; view.style.height = `${Math.floor(h)}px`;
  sheet.style.width = `${Math.floor(w) + sheetX}px`;
  if (foot.offsetHeight !== footH && again < 3) return layout(reset, again + 1); // 画纸变窄，底下的字可能折行
  const old = { ...cam };
  cam.w = Math.floor(w); cam.h = Math.floor(h);
  cam.dpr = Math.min(3, devicePixelRatio || 1);
  canvas.width = Math.round(cam.w * cam.dpr); canvas.height = Math.round(cam.h * cam.dpr);
  cam.fit = Math.min(cam.w / W, cam.h / H);
  if (reset || !old.fit) {
    cam.s = body.classList.contains('done') ? cam.fit : clamp(Math.max(cam.w / W, cam.h / H), cam.fit, cam.fit * 2);
    cam.x = (cam.w - W * cam.s) / 2; cam.y = (cam.h - H * cam.s) / 2;
  } else {
    const cx = (old.w / 2 - old.x) / old.s, cy = (old.h / 2 - old.y) / old.s;
    cam.s *= cam.fit / old.fit;
    cam.x = cam.w / 2 - cx * cam.s; cam.y = cam.h / 2 - cy * cam.s;
  }
  settle(cam);
  dirty = true;
}

function settle(c) {
  const { width: W, height: H } = game.puzzle;
  c.s = clamp(c.s, cam.fit, cam.fit * 7);
  const fw = W * c.s, fh = H * c.s;
  c.x = fw <= cam.w + 1 ? (cam.w - fw) / 2 : clamp(c.x, cam.w - fw, 0);
  c.y = fh <= cam.h + 1 ? (cam.h - fh) / 2 : clamp(c.y, cam.h - fh, 0);
  return c;
}

function zoomAt(px, py, k) {
  const s = clamp(cam.s * k, cam.fit, cam.fit * 7), q = s / cam.s;
  cam.x = px - (px - cam.x) * q; cam.y = py - (py - cam.y) * q; cam.s = s;
  settle(cam); glide = null; dirty = true;
}

function glideTo(target, ms = 600) {
  settle(target);
  if (calm.matches) { Object.assign(cam, target); dirty = true; return; }
  glide = { from: { s: cam.s, x: cam.x, y: cam.y }, to: target, at: performance.now(), ms };
}

const toWorld = (px, py) => [(px - cam.x) / cam.s, (py - cam.y) / cam.s];

// ---------- 画面 ----------

function commit(s) {
  const g = game.paint.getContext('2d');
  g.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  s.draw(g);
}

function render(now) {
  const { puzzle, paths } = game;
  if (!puzzle) return;
  const { width: W, height: H } = puzzle, d = cam.dpr;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(d * cam.s, 0, 0, d * cam.s, d * cam.x, d * cam.y);
  ctx.imageSmoothingQuality = 'high';

  // 铅笔线
  ctx.strokeStyle = '#77747f'; ctx.lineWidth = clamp(1.05 / cam.s, 0.35, 1.6); ctx.lineCap = 'round';
  if (intro < 1) {
    const n = Math.floor(paths.lines.length * ease(intro));
    for (let i = 0; i < n; i++) ctx.stroke(paths.lines[i]);
  } else ctx.stroke(game.allLines);

  ctx.drawImage(game.paint, 0, 0, W, H);
  for (const s of game.strokes) s.draw(ctx);

  // 数字
  ctx.setTransform(d, 0, 0, d, 0, 0);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const r of puzzle.regions) {
    if (game.filled.has(r.id)) continue;
    const x = r.x * cam.s + cam.x, y = r.y * cam.s + cam.y, room = r.r * cam.s;
    if (x < -20 || y < -20 || x > cam.w + 20 || y > cam.h + 20) continue;
    if (intro < 1 && r.id / puzzle.regions.length > intro * 1.3 - 0.3) continue;
    let ox = 0, big = 1;
    if (wiggle && wiggle.id === r.id) {
      const t = (now - wiggle.at) / 480;
      ox = Math.sin(t * Math.PI * 5) * 3.5 * (1 - t); big = 1 + 0.45 * Math.sin(t * Math.PI);
    }
    if (room < 4.2) { ctx.fillStyle = '#a3a0aa'; ctx.beginPath(); ctx.arc(x, y, 1.1, 0, 7); ctx.fill(); continue; }
    ctx.fillStyle = '#4a4852';
    ctx.font = `${clamp(room * 1.2, 8, 21) * big}px WenKai, sans-serif`;
    ctx.fillText(r.color + 1, x + ox, y + 0.5);
  }

  if (photoAmount > 0 && game.photo) {
    ctx.setTransform(d * cam.s, 0, 0, d * cam.s, d * cam.x, d * cam.y);
    if (photoAmount >= 1 || !reveal) { ctx.globalAlpha = Math.min(1, photoAmount); ctx.drawImage(game.photo, 0, 0, W, H); ctx.globalAlpha = 1; } else reveal.draw(ctx, game.photo, photoAmount, W, H);
  }

  if (ripple) {
    const t = (now - ripple.at) / 2100, r = puzzle.regions[ripple.id];
    ctx.setTransform(d, 0, 0, d, 0, 0);
    const x = r.x * cam.s + cam.x, y = r.y * cam.s + cam.y;
    for (let i = 0; i < 3; i++) {
      const q = clamp(t * 1.9 - i * 0.42, 0, 1);
      if (q <= 0 || q >= 1) continue;
      ctx.beginPath(); ctx.arc(x, y, 6 + q * 62, 0, 7);
      ctx.lineWidth = 4.5 * (1 - q) + 0.6; ctx.strokeStyle = `rgb(58 137 176 / ${0.85 * (1 - q)})`; ctx.stroke();
    }
  }
}

function tick(now) {
  requestAnimationFrame(tick);
  let live = false;
  if (glide) {
    const t = clamp((now - glide.at) / glide.ms, 0, 1), e = ease(t);
    for (const k of ['s', 'x', 'y']) cam[k] = glide.from[k] + (glide.to[k] - glide.from[k]) * e;
    if (t >= 1) glide = null;
    live = true;
  }
  if (intro < 1) { intro = clamp((now - game.introAt) / 1300, 0, 1); live = true; }
  if (game.strokes.length) {
    live = true;
    for (const s of game.strokes) {
      const t = clamp((now - s.at) / s.duration, 0, 1);
      s.advance(t < 1 ? 0.35 * t + 0.65 * ease(t) : 1);
      if (t >= 1) commit(s);
    }
    game.strokes = game.strokes.filter((s) => !s.finished);
    if (!game.strokes.length && game.phase === 'play' && game.filled.size === game.puzzle.regions.length) finale();
  }
  if (ripple) { live = true; if (now - ripple.at > 2100 || game.filled.has(ripple.id)) ripple = null; }
  if (wiggle) { live = true; if (now - wiggle.at > 480) wiggle = null; }
  moveBrush();
  if (live || dirty) { dirty = false; render(now); }
}

// ---------- 画笔 ----------

const hand = { x: 0, y: 0, inside: false, mouse: false }, tip = { x: 0, y: 0, on: false, stroke: null, bob: 0 };

function moveBrush() {
  const s = tip.stroke && game.strokes.includes(tip.stroke) ? tip.stroke : null;
  if (!s) tip.stroke = null;
  const show = !!s || (hand.mouse && hand.inside && !setup.open && (game.phase === 'play' || game.phase === 'loading'));
  if (show !== tip.on) { tip.on = show; brush.classList.toggle('on', show); if (show && !s) { tip.x = hand.x; tip.y = hand.y; } }
  if (!show) return;
  let tx = hand.x, ty = hand.y;
  if (s) {
    const b = view.getBoundingClientRect();
    tx = b.left + s.head[0] * cam.s + cam.x; ty = b.top + s.head[1] * cam.s + cam.y;
  }
  const far = Math.hypot(tx - tip.x, ty - tip.y);
  const k = s ? 0.7 : tip.home ? 1 : 0.4;
  tip.x += (tx - tip.x) * k; tip.y += (ty - tip.y) * k;
  if (!s && far < 3) tip.home = true;
  const lift = tip.bob > 0 ? Math.sin((tip.bob -= 0.07) * Math.PI) * 9 : 0;
  brush.style.transform = `translate(${tip.x.toFixed(1)}px, ${(tip.y + lift).toFixed(1)}px)`;
}

function dip() { tip.bob = 1; sound.dip(); }

addEventListener('pointermove', (e) => {
  hand.mouse = e.pointerType !== 'touch';
  body.classList.toggle('fine-pointer', hand.mouse);
  hand.x = e.clientX; hand.y = e.clientY;
  hand.inside = !!e.target.closest?.('#view, #palette');
  // 手已经挪走了，就让画笔跟回来，剩下的笔触自己画完
  if (tip.stroke && hand.mouse && Math.hypot(e.clientX - tip.stroke.px, e.clientY - tip.stroke.py) > 26) { tip.stroke = null; tip.home = false; }
}, { passive: true });
document.documentElement.addEventListener('pointerleave', () => { hand.inside = false; });

// ---------- 玩法 ----------

const note = (t) => { $('note').textContent = t; };
let noteTimer;
function progress() {
  const n = game.puzzle.regions.length - game.filled.size;
  note(n ? `填好 ${game.filled.size} 格，还剩 ${n} 格。` : '填满了。');
}
function flash(t, ms = 2200) { note(t); clearTimeout(noteTimer); noteTimer = setTimeout(() => { if (game.phase === 'play') progress(); }, ms); }

function pick(i) {
  game.color = i;
  palette.select(i);
  brushTip.style.fill = css(game.puzzle.palette[i]);
  if (game.phase === 'play') store.write({ color: i });
}

function nextColor(step = 1) {
  const n = game.left.length;
  for (let k = 1; k <= n; k++) { const i = (((game.color + step * k) % n) + n) % n; if (game.left[i]) return i; }
  return game.color;
}

function tap(px, py, slop) {
  if (game.phase !== 'play') return;
  const { puzzle } = game, { width: W, height: H, labels } = puzzle;
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? null : puzzle.regions[labels[Math.floor(y) * W + Math.floor(x)]]);
  const [x, y] = toWorld(px, py);
  let r = at(x, y);
  const fits = (q) => q && q.color === game.color && !game.filled.has(q.id);
  if (!fits(r)) { // 手指粗，附近有对的格子就算点中
    search: for (const d of [0.5, 1]) for (let a = 0; a < 8; a++) {
      const q = at(x + (Math.cos(a * 0.785) * slop * d) / cam.s, y + (Math.sin(a * 0.785) * slop * d) / cam.s);
      if (fits(q)) { r = q; break search; }
    }
  }
  if (!r || game.filled.has(r.id)) return;
  if (r.color !== game.color) {
    wiggle = { id: r.id, at: performance.now() };
    sound.wrong();
    flash(`这一格要用 ${r.color + 1} 号，${game.names[r.color]}。`);
    return;
  }
  fill(r, [x, y]);
}

function fill(r, from) {
  const { puzzle } = game;
  const s = new Stroke(r, puzzle, game.paths.regions[r.id], puzzle.palette[r.color], from);
  if (calm.matches) s.duration = 160;
  s.at = performance.now(); s.px = hand.x; s.py = hand.y;
  game.strokes.push(s); tip.stroke = s; tip.home = false;
  game.filled.add(r.id); game.order.push(r.id);
  const left = --game.left[r.color];
  palette.setLeft(r.color, left);
  sound.brush(s.duration, s.length / (Math.sqrt(r.area) * 1.4));
  saveProgress();
  if (left) { clearTimeout(noteTimer); progress(); return; }
  // 这个颜色找全了：颜料坑空掉，顺手蘸下一个
  setTimeout(() => sound.empty(), 650);
  if (game.filled.size < puzzle.regions.length) {
    flash(`${r.color + 1} 号${game.names[r.color]}用完了。`, 2600);
    const c = r.color, mine = round;
    setTimeout(() => { if (mine === round && game.phase === 'play' && game.color === c) { pick(nextColor()); tip.bob = 1; } }, 1350);
  } else note('填满了。');
}

function hint() {
  if (game.phase !== 'play') return;
  if (!game.left[game.color]) pick(nextColor());
  const [cx, cy] = toWorld(cam.w / 2, cam.h / 2);
  const rest = game.puzzle.regions.filter((r) => r.color === game.color && !game.filled.has(r.id) && r.id !== ripple?.id);
  const r = rest.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
  if (!r) return;
  const s = Math.max(cam.s, Math.min(9 / r.r, cam.fit * 7)), x = r.x * cam.s + cam.x, y = r.y * cam.s + cam.y;
  if (s > cam.s * 1.02 || x < 40 || y < 40 || x > cam.w - 40 || y > cam.h - 40) glideTo({ s, x: cam.w / 2 - r.x * s, y: cam.h / 2 - r.y * s });
  ripple = { id: r.id, at: performance.now() + 150 };
  sound.drop();
}

// ---------- 照片浮现 ----------

function animatePhoto(to, ms) {
  return new Promise((done) => {
    const from = photoAmount, t0 = performance.now(), mine = round;
    if (calm.matches) { reveal = null; ms = 500; }
    (function step(now) {
      if (mine !== round) return done(false);
      const t = clamp((now - t0) / ms, 0, 1);
      photoAmount = from + (to - from) * t; dirty = true;
      if (t < 1) requestAnimationFrame(step); else done(true);
    })(t0);
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function finale() {
  const mine = round, { width: W, height: H } = game.puzzle, last = game.puzzle.regions[game.order[game.order.length - 1]];
  setPhase('reveal');
  clearTimeout(noteTimer);
  note('填满了。等颜料干一下。');
  await wait(900);
  if (mine !== round) return;
  body.classList.add('done', 'busy');
  $('flip').textContent = '看填色画';
  layout(false);
  glideTo({ s: cam.fit, x: 0, y: 0 }, 900);
  await wait(900);
  if (mine !== round) return;
  for (let i = 0; i < 100 && !game.photo; i++) await wait(100);
  if (mine !== round) return;
  reveal = new Reveal(W, H, [last.x, last.y]);
  sound.finale();
  if (!(await animatePhoto(1, 5600))) return;
  setPhase('done');
  body.classList.remove('busy');
  note('原来是这张照片。');
}

async function replay() {
  if (game.phase !== 'done') return;
  const mine = round, { puzzle } = game;
  setPhase('reveal'); body.classList.add('busy');
  note('从第一笔开始。');
  photoAmount = 0;
  game.paint.getContext('2d').setTransform(1, 0, 0, 1, 0, 0);
  game.paint.getContext('2d').clearRect(0, 0, game.paint.width, game.paint.height);
  game.filled = new Set();
  const gap = clamp(11000 / game.order.length, 24, 110);
  for (const id of game.order) {
    const r = puzzle.regions[id];
    const s = new Stroke(r, puzzle, game.paths.regions[id], puzzle.palette[r.color], [r.x, r.y]);
    s.duration = 420; s.at = performance.now(); s.px = s.py = 0;
    game.strokes.push(s); game.filled.add(id);
    await wait(gap);
    if (mine !== round) return;
  }
  await wait(1000);
  if (mine !== round) return;
  if (!(await animatePhoto(1, 3200))) return;
  setPhase('done'); body.classList.remove('busy');
  $('flip').textContent = '看填色画';
  note('原来是这张照片。');
}

async function flip() {
  if (game.phase !== 'done') return;
  const toPaint = photoAmount >= 1;
  body.classList.add('busy');
  if (!reveal) { const { width: W, height: H } = game.puzzle; reveal = new Reveal(W, H, [W / 2, H / 2]); }
  await animatePhoto(toPaint ? 0 : 1, 1100);
  body.classList.remove('busy');
  $('flip').textContent = toPaint ? '看照片' : '看填色画';
}

function save() {
  const showing = photoAmount >= 1 ? game.photo : game.paint;
  const w = showing.naturalWidth || showing.width, h = showing.naturalHeight || showing.height;
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  c.getContext('2d').drawImage(showing, 0, 0);
  c.toBlob((b) => {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(b), download: photoAmount >= 1 ? '照片.png' : '填色画.png' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, 'image/png');
}

// ---------- 手势：点、拖、捏、滚 ----------

const fingers = new Map();
let gesture = null;
const local = (e) => { const b = view.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };

canvas.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  canvas.setPointerCapture(e.pointerId);
  hand.x = e.clientX; hand.y = e.clientY;
  if (e.pointerType === 'touch') hand.mouse = false;
  fingers.set(e.pointerId, local(e));
  const [x, y] = local(e);
  if (fingers.size === 1) gesture = { x, y, cx: cam.x, cy: cam.y, moved: false, slop: e.pointerType === 'touch' ? 9 : 5 };
  else if (fingers.size === 2) {
    const [a, b] = [...fingers.values()];
    gesture = { pinch: Math.hypot(a[0] - b[0], a[1] - b[1]), mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2, moved: true };
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (!fingers.has(e.pointerId) || !gesture) return;
  const p = local(e);
  fingers.set(e.pointerId, p);
  if (gesture.pinch && fingers.size >= 2) {
    const [a, b] = [...fingers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    cam.x += mx - gesture.mx; cam.y += my - gesture.my;
    zoomAt(mx, my, d / gesture.pinch);
    Object.assign(gesture, { pinch: d, mx, my });
  } else if (!gesture.pinch) {
    if (!gesture.moved && Math.hypot(p[0] - gesture.x, p[1] - gesture.y) > gesture.slop) { gesture.moved = true; if (cam.s > cam.fit * 1.01) body.classList.add('panning'); }
    if (gesture.moved) { glide = null; cam.x = gesture.cx + p[0] - gesture.x; cam.y = gesture.cy + p[1] - gesture.y; settle(cam); dirty = true; }
  }
});
const lift = (e, ok) => {
  if (!fingers.delete(e.pointerId)) return;
  if (ok && gesture && !gesture.moved) tap(gesture.x, gesture.y, e.pointerType === 'touch' ? 12 : 3);
  if (!fingers.size) { gesture = null; body.classList.remove('panning'); } else gesture = { moved: true, pinch: 0, x: 0, y: 0, cx: cam.x, cy: cam.y, slop: 0, stale: true };
  if (gesture?.stale) { const [q] = fingers.values(); gesture.x = q[0]; gesture.y = q[1]; }
};
canvas.addEventListener('pointerup', (e) => lift(e, true));
canvas.addEventListener('pointercancel', (e) => lift(e, false));
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!game.puzzle) return;
  const [x, y] = local(e);
  zoomAt(x, y, Math.exp(-clamp(e.deltaY * (e.deltaMode ? 18 : 1), -120, 120) * (e.ctrlKey ? 0.009 : 0.0022)));
}, { passive: false });

const zoomStep = (k) => {
  const s = clamp(cam.s * k, cam.fit, cam.fit * 7), q = s / cam.s;
  glideTo({ s, x: cam.w / 2 - (cam.w / 2 - cam.x) * q, y: cam.h / 2 - (cam.h / 2 - cam.y) * q }, 260);
};
$('zoom-in').onclick = () => zoomStep(1.5);
$('zoom-out').onclick = () => zoomStep(1 / 1.5);
$('hint').onclick = hint;
$('flip').onclick = flip;
$('replay').onclick = replay;
$('save').onclick = save;

const setMute = (v) => { sound.muted = v; $('mute').setAttribute('aria-pressed', v); };
$('mute').onclick = () => { setMute(!sound.muted); store.write({ muted: sound.muted }); };

addEventListener('keydown', (e) => {
  if (setup.open || e.metaKey || e.ctrlKey || e.altKey || !game.puzzle) return;
  if (e.key === 'ArrowRight' || e.key === ']') { pick(nextColor(1)); dip(); } else if (e.key === 'ArrowLeft' || e.key === '[') { pick(nextColor(-1)); dip(); } else if (e.key === 'h') hint(); else if (e.key === 'm') $('mute').click(); else if (e.key === '=' || e.key === '+') zoomStep(1.5); else if (e.key === '-') zoomStep(1 / 1.5);
});

// ---------- 换照片 ----------

let chosen = null; // 选中的照片 data URL；'example' 表示示例
const opts = ['colors', 'regions', 'drift'];
const driftWord = (v) => (v < 0.35 ? '有点像' : v < 0.65 ? '猜不出' : '完全乱');
function showOpts() {
  for (const k of opts) {
    const v = +$(`o-${k}`).value;
    $(`o-${k}`).parentElement.querySelector('output').textContent = k === 'colors' ? `${v} 种` : k === 'regions' ? `约 ${v} 格` : driftWord(v);
  }
}
opts.forEach((k) => { $(`o-${k}`).oninput = showOpts; });

function choose(src) {
  chosen = src;
  const t = $('thumb');
  t.hidden = src === 'example' || src === game.source;
  if (!t.hidden) t.src = src;
  $('drop-text').textContent = src === 'example' ? '示例照片' : '现在这张照片';
  $('drop-sub').textContent = '点这里或拖进来，换成别的';
  $('example').hidden = src === 'example';
  $('start').disabled = false;
}

function openSetup() {
  choose(game.source);
  $('file').value = '';
  $('o-colors').value = DEFAULTS.colors; $('o-regions').value = 200; $('o-drift').value = DEFAULTS.drift;
  showOpts();
  const busy = game.phase === 'play' && game.filled.size;
  $('setup-warn').textContent = busy ? '开始新的一张后，现在这张的进度会清掉。' : '';
  $('cancel').textContent = busy ? '接着画现在这张' : '取消';
  setup.showModal();
}
$('change').onclick = openSetup;
$('again').onclick = openSetup;
$('cancel').onclick = () => setup.close();
$('example').onclick = () => choose('example');

async function takeFile(f) {
  if (!f) return;
  try {
    const url = URL.createObjectURL(f), im = await loadImage(url);
    choose(toCanvas(im, 1280).toDataURL('image/jpeg', 0.86));
    URL.revokeObjectURL(url);
  } catch {
    chosen = null; $('start').disabled = true; $('thumb').hidden = true;
    $('drop-text').textContent = '这个文件打不开';
    $('drop-sub').textContent = '换一张 JPG 或 PNG 试试';
  }
}
$('file').onchange = (e) => takeFile(e.target.files[0]);
const drop = $('drop');
['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => takeFile(e.dataTransfer.files[0]));

$('start').onclick = () => {
  const o = { colors: +$('o-colors').value, regions: +$('o-regions').value, drift: +$('o-drift').value };
  const plain = chosen === 'example' && o.colors === DEFAULTS.colors && o.regions === 200 && o.drift === DEFAULTS.drift;
  setup.close();
  game.photo = null;
  start({ source: chosen, options: plain ? undefined : { ...o, seed: 1 + Math.floor(Math.random() * 9999) } });
};

const start = (o) => begin(o).catch((e) => {
  console.error(e);
  loading('没能打开这张照片。点“换照片”再试一次');
});

// ---------- 开始 ----------

new ResizeObserver(() => layout(false)).observe(document.documentElement);
addEventListener('orientationchange', () => setTimeout(() => layout(true), 200));
requestAnimationFrame(tick);

const saved = store.read();
setMute(!!saved.muted);
start(saved.source ? { source: saved.source, packed: saved.packed || undefined, order: saved.order || [], color: saved.color || 0 } : { source: 'example' });
