import { mulberry32 } from './segment.js';
import { css, shade, lightness } from './colors.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  e.append(...kids);
  return e;
};

const SHAPES = {
  tall: {
    box: [300, 640],
    wood: 'M152 6C248 2 296 84 294 204C292 330 299 424 283 512C266 602 196 640 140 632C92 625 82 590 80 552C78 520 62 502 40 484C12 460 5 420 5 352C4 280 4 214 14 142C28 48 78 9 152 6Z',
    hole: [112, 512, 25, 31, -18],
    track: 'M46 420C36 330 38 236 48 160C60 78 98 46 152 45C218 44 252 112 251 206C250 320 256 420 243 498C234 552 212 580 172 588',
    mix: [148, 262, 1.12],
    grain: ['M20 120C90 90 190 130 292 100', 'M8 230C100 200 180 260 296 226', 'M6 330C90 350 190 300 294 340', 'M8 420C110 400 200 450 292 420', 'M80 560C140 540 200 580 270 556', 'M50 60C120 50 200 70 270 60'],
    maxR: 29,
  },
  wide: {
    box: [390, 176],
    wood: 'M60 5C130 -1 260 1 318 5C364 8 386 40 386 86C386 138 362 168 310 171C240 175 130 175 66 171C22 168 4 134 4 88C4 40 20 9 60 5Z',
    hole: [343, 88, 17, 13, 0],
    rows: true,
    mix: [66, 88, 0.5],
    grain: ['M10 50C120 34 260 64 380 44', 'M6 96C130 80 250 112 384 92', 'M14 136C130 124 260 150 376 134'],
    maxR: 25,
  },
};

// 一坨颜料的外形：圆上加几层低频起伏
function blob(r, rand, wobble = 0.1, n = 26) {
  const a = [rand() * 6.3, rand() * 6.3, rand() * 6.3], P = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const q = r * (1 + wobble * (0.6 * Math.sin(2 * t + a[0]) + 0.5 * Math.sin(3 * t + a[1]) + 0.35 * Math.sin(5 * t + a[2])));
    P.push([Math.cos(t) * q, Math.sin(t) * q]);
  }
  let d = '';
  P.forEach((p, i) => {
    const q = P[(i + 1) % n], m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    d += i ? `Q${p[0].toFixed(1)} ${p[1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}` : `M${m[0].toFixed(1)} ${m[1].toFixed(1)}`;
  });
  const p = P[0], m = [(P[0][0] + P[1][0]) / 2, (P[0][1] + P[1][1]) / 2];
  return d + `Q${p[0].toFixed(1)} ${p[1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}Z`;
}

const SMEAR = 'M-52 -8C-46 -30 -18 -26 2 -31C24 -36 50 -30 54 -12C57 2 44 6 47 16C50 28 26 33 6 28C-8 25 -16 34 -32 28C-46 22 -40 12 -52 8C-58 4 -54 0 -52 -8Z';

export class Palette {
  constructor(host, { palette, totals }, onPick, onHold) {
    Object.assign(this, { host, palette, totals, onPick, onHold });
    this.left = totals.slice();
    this.current = 0;
  }

  layout(kind) {
    if (this.kind === kind) return;
    this.kind = kind;
    const S = SHAPES[kind], [W, H] = S.box, K = this.palette.length;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'palette-svg', role: 'group', 'aria-label': '调色盘' });
    const cut = `${S.wood}`;
    const [hx, hy, rx, ry, rot] = S.hole;
    svg.append(
      el('defs', {},
        el('mask', { id: 'thumb-hole' }, el('rect', { width: W, height: H, fill: '#fff' }), el('ellipse', { cx: hx, cy: hy, rx, ry, transform: `rotate(${rot} ${hx} ${hy})`, fill: '#000' })),
        el('clipPath', { id: 'board' }, el('path', { d: cut })),
        el('linearGradient', { id: 'birch', x1: 0, y1: 0, x2: 1, y2: 1 },
          el('stop', { offset: 0, 'stop-color': '#f0dcb4' }), el('stop', { offset: 0.55, 'stop-color': '#e5cb9b' }), el('stop', { offset: 1, 'stop-color': '#d6b680' })),
        el('radialGradient', { id: 'hollow', cx: 0.5, cy: 0.62, r: 0.62 },
          el('stop', { offset: 0, 'stop-color': '#dcc08d' }), el('stop', { offset: 0.72, 'stop-color': '#cfae76' }), el('stop', { offset: 1, 'stop-color': '#a98650' }))));
    const board = el('g', { mask: 'url(#thumb-hole)', class: 'board' },
      el('path', { d: cut, fill: 'url(#birch)' }),
      el('g', { 'clip-path': 'url(#board)', fill: 'none', stroke: '#b8935a', 'stroke-opacity': 0.28, 'stroke-width': 1.2 }, ...S.grain.flatMap((d, i) => [el('path', { d }), el('path', { d, transform: `translate(0 ${9 + i * 3})`, 'stroke-opacity': 0.16 })])),
      el('path', { d: cut, fill: 'none', stroke: '#fff3d6', 'stroke-width': 3, 'stroke-opacity': 0.55, transform: `translate(${W * 0.004} ${H * 0.003})` }));
    svg.append(board, el('ellipse', { cx: hx, cy: hy, rx: rx + 1, ry: ry + 1, transform: `rotate(${rot} ${hx} ${hy})`, fill: 'none', stroke: '#a47f49', 'stroke-width': 2, 'stroke-opacity': 0.7 }));

    svg.append(this.thumbHole(hx, hy, Math.max(rx, 24), Math.max(ry, 24), rot));

    // 中间的调色区：当前蘸着的颜色
    const [mx, my, ms] = S.mix;
    this.smear = el('path', { d: SMEAR, class: 'smear' });
    this.smearHair = el('path', { d: 'M-40 -6C-16 -16 18 -20 44 -14M-42 6C-10 -4 20 -4 40 4M-32 18C-10 12 14 14 34 18', fill: 'none', stroke: '#fff', 'stroke-opacity': 0.25, 'stroke-width': 2.4, 'stroke-linecap': 'round' });
    const wide = kind === 'wide';
    this.nameText = el('text', { x: wide ? 108 : mx, y: wide ? my + 7 : my + 72, 'text-anchor': wide ? 'start' : 'middle', class: 'paint-name', 'font-size': wide ? 20 : 27 });
    this.leftText = el('text', { x: wide ? 312 : mx, y: wide ? my + 6 : my + 98, 'text-anchor': wide ? 'end' : 'middle', class: 'paint-left', 'font-size': wide ? 15 : 17 });
    svg.append(el('g', { transform: `translate(${mx} ${my}) scale(${ms})` }, this.smear, this.smearHair), this.nameText, this.leftText);

    // 颜料坑
    const spots = [];
    let gap;
    if (S.rows) {
      const top = Math.ceil(K / 2), bot = K - top;
      gap = 352 / top;
      for (let i = 0; i < top; i++) spots.push([19 + gap * (i + 0.5), 38 - 3 * Math.sin((Math.PI * (i + 0.5)) / top)]);
      const g2 = 352 / bot;
      for (let i = 0; i < bot; i++) spots.push([19 + g2 * (i + 0.5), 138 + 3 * Math.sin((Math.PI * (i + 0.5)) / bot)]);
    } else {
      const track = el('path', { d: S.track }), len = track.getTotalLength();
      gap = len / Math.max(1, K - 1);
      for (let i = 0; i < K; i++) { const p = track.getPointAtLength(gap * i); spots.push([p.x, p.y]); }
    }
    const r = Math.min(S.maxR, gap * 0.43);
    this.wells = spots.map(([x, y], i) => {
      const rand = mulberry32(i * 31 + 3), c = this.palette[i], dark = lightness(c) < 66;
      const g = el('g', { class: 'well', transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})`, tabindex: 0, role: 'button' });
      const shape = blob(r * 0.84, rand);
      const paint = el('g', { class: 'paint' },
        el('path', { d: shape, fill: css(shade(c, -0.28)), transform: 'translate(0 1.8)' }),
        el('path', { d: shape, fill: css(c) }),
        el('path', { d: blob(r * 0.5, rand, 0.16), fill: css(shade(c, 0.13)), transform: `translate(${-r * 0.1} ${-r * 0.12})` }),
        el('path', { d: `M${-r * 0.5} ${-r * 0.26}Q${-r * 0.32} ${-r * 0.6} ${r * 0.06} ${-r * 0.6}`, fill: 'none', stroke: '#fff', 'stroke-width': r * 0.11, 'stroke-linecap': 'round', 'stroke-opacity': 0.75 }));
      const num = el('text', { class: 'num', y: r * 0.27, 'text-anchor': 'middle', 'font-size': (r * 0.8).toFixed(1), style: `fill:${dark ? '#fffdf6' : '#3f3a44'}` });
      num.textContent = i + 1;
      g.append(
        el('circle', { r: Math.max(r + 3, 20), fill: 'transparent' }),
        el('circle', { r, fill: 'url(#hollow)' }),
        el('path', { class: 'stain', d: blob(r * 0.72, rand, 0.2), fill: css(c) }),
        el('path', { class: 'stain dry', d: `M${-r * 0.5} ${r * 0.1}Q0 ${r * 0.62} ${r * 0.52} ${r * 0.02}`, fill: 'none', stroke: css(shade(c, -0.15)), 'stroke-width': r * 0.14, 'stroke-linecap': 'round' }),
        paint, num,
        el('path', { class: 'tick', d: `M${-r * 0.36} ${r * 0.02}L${-r * 0.08} ${r * 0.32}L${r * 0.42} ${-r * 0.36}`, pathLength: 1 }),
        el('path', { class: 'ring', d: blob(r + 2.5, rand, 0.025, 40) }));
      g.addEventListener('click', () => this.onPick(i));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.onPick(i); } });
      svg.append(g);
      return { g, paint };
    });
    this.host.replaceChildren(svg);
    this.left.forEach((_, i) => this.update(i));
    this.select(this.current);
  }

  // 长按拇指孔
  thumbHole(cx, cy, rx, ry, rot) {
    const e = el('ellipse', { cx, cy, rx, ry, transform: `rotate(${rot} ${cx} ${cy})`, fill: 'transparent', class: 'thumb-hole' });
    let timer = 0, x = 0, y = 0;
    const off = () => clearTimeout(timer);
    e.addEventListener('pointerdown', (ev) => { x = ev.clientX; y = ev.clientY; off(); timer = setTimeout(() => this.onHold?.(), 900); });
    e.addEventListener('pointermove', (ev) => { if (Math.hypot(ev.clientX - x, ev.clientY - y) > 14) off(); });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) e.addEventListener(t, off);
    e.addEventListener('contextmenu', (ev) => ev.preventDefault());
    return e;
  }

  setLeft(i, n) { this.left[i] = n; this.update(i); if (i === this.current) this.caption(); }

  update(i) {
    if (!this.wells) return;
    const { g, paint } = this.wells[i], n = this.left[i], f = n / this.totals[i];
    // 颜料越用越少，但留足写数字的地方；用完就空了
    paint.style.transform = `scale(${n ? (0.66 + 0.34 * Math.sqrt(f)).toFixed(3) : 0})`;
    g.classList.toggle('empty', n === 0);
    g.setAttribute('aria-label', n ? `${i + 1} 号，还剩 ${n} 格` : `${i + 1} 号，已用完`);
  }

  select(i) {
    this.current = i;
    this.wells?.forEach((w, j) => { w.g.classList.toggle('on', j === i); w.g.setAttribute('aria-pressed', j === i); });
    this.caption();
  }

  caption() {
    if (!this.wells) return;
    const i = this.current, n = this.left[i];
    this.smear.style.fill = css(this.palette[i]);
    this.nameText.textContent = `${i + 1} 号`;
    this.leftText.textContent = `还剩 ${n} 格`;
  }

  center(i) {
    const b = this.wells[i].g.getBoundingClientRect();
    return [b.left + b.width / 2, b.top + b.height / 2];
  }
}
