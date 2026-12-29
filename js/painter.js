import { mulberry32, noise2 } from './segment.js';
import { css, shade } from './colors.js';

// 颜料层的分辨率：画面坐标 1 单位 = SCALE 像素
export const SCALE = 2;

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.ceil(w)), height: Math.max(1, Math.ceil(h)) });

let grain;
function paperGrain(ctx) {
  if (!grain) {
    const c = canvas(256, 256), g = c.getContext('2d'), im = g.createImageData(256, 256), r = mulberry32(5);
    for (let i = 0; i < 65536; i++) {
      const x = i % 256, y = i >> 8;
      const v = r() * 0.6 + 0.4 * (noise2(x / 5, y / 5, 9) * 0.5 + 0.5);
      const dark = v < 0.5;
      im.data.set([dark ? 40 : 255, dark ? 32 : 255, dark ? 44 : 250, Math.abs(v - 0.5) * 62], i * 4);
    }
    g.putImageData(im, 0, 0);
    grain = c;
  }
  return ctx.createPattern(grain, 'repeat');
}

// 一次落笔：沿着这块的长边来回刷，直到刷满
export class Stroke {
  constructor(region, puzzle, path, color, from) {
    this.region = region;
    this.color = color;
    const rand = (this.rand = mulberry32(region.id * 101 + 7));
    const pad = 3, [x0, y0, x1, y1] = region.box;
    this.ox = x0 - pad; this.oy = y0 - pad;
    this.w = x1 - x0 + pad * 2; this.h = y1 - y0 + pad * 2;

    this.mask = canvas(this.w * SCALE, this.h * SCALE);
    this.ink = canvas(this.w * SCALE, this.h * SCALE);
    this.out = canvas(this.w * SCALE, this.h * SCALE);
    const m = this.mask.getContext('2d');
    m.setTransform(SCALE, 0, 0, SCALE, -this.ox * SCALE, -this.oy * SCALE);
    m.fill(path, 'evenodd');
    m.lineWidth = 1.5; m.lineJoin = 'round';
    m.stroke(path); // 稍微盖过铅笔线，相邻两块之间不留白缝
    this.path = path;

    this.size = Math.max(9, Math.min(32, Math.sqrt(region.area) * 0.27));
    this.route(puzzle, from, rand);
    this.hairs = this.makeHairs(rand);
    this.done = 0; // 已经画到的点
    this.k = this.ink.getContext('2d');
    this.k.setTransform(SCALE, 0, 0, SCALE, -this.ox * SCALE, -this.oy * SCALE);
    this.k.lineJoin = 'round';
    this.duration = Math.max(480, Math.min(1450, 380 + this.length * 0.85));
    this.head = this.pts[0];
  }

  // 之字形路线
  route({ labels, width: W }, from, rand) {
    const { region: g, size } = this;
    const th = g.angle + (rand() - 0.5) * 0.5, c = Math.cos(th), s = Math.sin(th);
    const gap = size * 0.66, [x0, y0, x1, y1] = g.box;
    const rows = new Map();
    let vMin = Infinity;
    const each = (fn) => {
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2)
        if (labels[y * W + x] === g.id) fn((x - g.x) * c + (y - g.y) * s, -(x - g.x) * s + (y - g.y) * c);
    };
    each((u, v) => { if (v < vMin) vMin = v; });
    each((u, v) => {
      const i = Math.floor((v - vMin) / gap);
      const r = rows.get(i);
      if (!r) rows.set(i, [u, u]); else { if (u < r[0]) r[0] = u; if (u > r[1]) r[1] = u; }
    });
    const back = (u, v) => [g.x + u * c - v * s, g.y + u * s + v * c];
    let idx = [...rows.keys()].sort((a, b) => a - b);
    // 从离鼠标近的那头起笔
    const mid = (i) => back((rows.get(i)[0] + rows.get(i)[1]) / 2, vMin + (i + 0.5) * gap);
    const d = (p) => Math.hypot(p[0] - from[0], p[1] - from[1]);
    if (d(mid(idx[idx.length - 1])) < d(mid(idx[0]))) idx.reverse();
    let dir = d(back(rows.get(idx[0])[0], 0)) < d(back(rows.get(idx[0])[1], 0)) ? 1 : -1;
    const knots = [];
    for (const i of idx) {
      const [a, b] = rows.get(i), v = vMin + (i + 0.5) * gap, over = size * 0.2;
      const j = () => (rand() - 0.5) * size * 0.22;
      const ends = [[a - over, v + j()], [(a + b) / 2, v + j()], [b + over, v + j()]];
      if (dir < 0) ends.reverse();
      for (const [u, w] of ends) knots.push(back(u, w));
      dir = -dir;
    }
    // Catmull-Rom 插值成顺滑的手势
    const pts = [];
    for (let i = 0; i < knots.length - 1; i++) {
      const p0 = knots[Math.max(0, i - 1)], p1 = knots[i], p2 = knots[i + 1], p3 = knots[Math.min(knots.length - 1, i + 2)];
      const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 3));
      for (let k = 0; k < n; k++) {
        const t = k / n, t2 = t * t, t3 = t2 * t, q = [0, 0];
        for (let e = 0; e < 2; e++)
          q[e] = 0.5 * (2 * p1[e] + (p2[e] - p0[e]) * t + (2 * p0[e] - 5 * p1[e] + 4 * p2[e] - p3[e]) * t2 + (3 * p1[e] - p0[e] - 3 * p2[e] + p3[e]) * t3);
        pts.push(q);
      }
    }
    pts.push(knots[knots.length - 1]);
    let len = 0;
    pts.forEach((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      p.nx = -dy / l; p.ny = dx / l;
      if (i) len += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
      p.s = len;
    });
    this.pts = pts; this.length = len;
  }

  makeHairs(rand) {
    const n = Math.round(this.size * 0.95), out = [];
    for (let i = 0; i < n; i++) {
      const o = (i + rand()) / n - 0.5, rim = Math.abs(o) > 0.4;
      const t = rim ? -0.1 - rand() * 0.08 : (rand() - 0.46) * 0.26;
      out.push({ o: o * this.size, w: 0.5 + rand() * 1.3, a: rim ? 0.45 : 0.25 + rand() * 0.45, c: css(shade(this.color, t)), k: rand() * 99, dry: 0.15 + rand() * 0.5 });
    }
    return out;
  }

  // t: 0..1
  advance(t) {
    const { pts, k, size } = this, last = pts.length - 1;
    let to = this.done;
    const goal = t * this.length;
    while (to < last && pts[to].s < goal) to++;
    if (t >= 1) to = last;
    if (to > this.done) {
      const a = Math.max(0, this.done - 1);
      k.globalAlpha = 1; k.lineCap = 'round'; k.strokeStyle = css(this.color); k.lineWidth = size;
      k.beginPath(); k.moveTo(pts[a][0], pts[a][1]);
      for (let i = a + 1; i <= to; i++) k.lineTo(pts[i][0], pts[i][1]);
      k.stroke();
      // 重画一小段旧的刷毛，免得圆头把它盖掉
      const b = Math.max(0, this.done - Math.ceil(size / 5));
      k.lineCap = 'butt';
      for (const h of this.hairs) {
        k.globalAlpha = h.a; k.strokeStyle = h.c; k.lineWidth = h.w;
        k.beginPath();
        let pen = false;
        for (let i = b; i <= to; i++) {
          const p = pts[i], on = noise2(p.s / 26 + h.k, h.k, 3) > h.dry - 0.75;
          const x = p[0] + p.nx * h.o, y = p[1] + p.ny * h.o;
          if (on && pen) k.lineTo(x, y); else k.moveTo(x, y);
          pen = on;
        }
        k.stroke();
      }
      k.globalAlpha = 1;
      this.done = to;
      this.head = pts[to];
    }
    if (t >= 1 && !this.finished) {
      this.finished = true;
      // 漏刷的小角落补上薄薄一层，再给边缘加一点颜料堆积
      k.globalCompositeOperation = 'destination-over';
      k.fillStyle = css(shade(this.color, 0.07));
      k.fillRect(this.ox, this.oy, this.w, this.h);
      k.globalCompositeOperation = 'source-over';
      k.strokeStyle = css(shade(this.color, -0.35), 0.16); k.lineWidth = 3.2; k.stroke(this.path);
      k.strokeStyle = css(shade(this.color, -0.35), 0.1); k.lineWidth = 7; k.stroke(this.path);
    }
    this.compose();
  }

  compose() {
    const g = this.out.getContext('2d'), { width: w, height: h } = this.out;
    g.globalCompositeOperation = 'copy';
    g.drawImage(this.ink, 0, 0);
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = paperGrain(g);
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(this.mask, 0, 0);
    g.globalCompositeOperation = 'source-over';
  }

  draw(ctx) { ctx.drawImage(this.out, this.ox, this.oy, this.out.width / SCALE, this.out.height / SCALE); }
}

export function makePaths(puzzle) {
  const { chains, rings } = puzzle;
  const add = (path, pts, back, first) => {
    const n = pts.length / 2, at = (i) => (back ? n - 1 - i : i);
    const X = (i) => pts[2 * at(i)], Y = (i) => pts[2 * at(i) + 1];
    if (first) path.moveTo(X(0), Y(0)); else path.lineTo(X(0), Y(0));
    for (let i = 1; i < n - 1; i++) path.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
    path.lineTo(X(n - 1), Y(n - 1));
  };
  const regions = rings.map((rs) => {
    const p = new Path2D();
    for (const ring of rs) {
      ring.forEach((ref, i) => add(p, chains[Math.abs(ref) - 1].pts, ref < 0, i === 0));
      p.closePath();
    }
    return p;
  });
  const lines = chains.filter((c) => !c.edge).map((c) => { const p = new Path2D(); add(p, c.pts, false, true); return p; });
  return { regions, lines };
}

// 照片像显影一样从最后一笔的位置漫开
export class Reveal {
  constructor(W, H, from) {
    const w = (this.w = 240), h = (this.h = Math.round((240 * H) / W));
    this.field = new Float32Array(w * h);
    let max = 0;
    const cx = (from[0] / W) * w, cy = (from[1] / H) * h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = Math.hypot(x - cx, y - cy) / w + 0.22 * noise2(x / 26, y / 26, 3) + 0.1 * noise2(x / 9, y / 9, 4) + 0.03 * noise2(x / 2.5, y / 2.5, 5);
      this.field[y * w + x] = v; if (v > max) max = v;
    }
    this.max = max; this.mask = canvas(w, h);
    this.g = this.mask.getContext('2d');
    this.im = this.g.createImageData(w, h);
    this.buf = canvas(W, H);
  }

  draw(ctx, photo, t, W, H) {
    if (t <= 0) return;
    if (t >= 1) { ctx.drawImage(photo, 0, 0, W, H); return; }
    const soft = 0.2, edge = -0.35 + (this.max + 0.35 + soft) * t, { data } = this.im;
    for (let i = 0; i < this.field.length; i++) {
      const v = Math.max(0, Math.min(1, (edge - this.field[i]) / soft));
      data[4 * i + 3] = 255 * v * v * (3 - 2 * v);
    }
    this.g.putImageData(this.im, 0, 0);
    const b = this.buf.getContext('2d');
    b.globalCompositeOperation = 'copy'; b.imageSmoothingQuality = 'high';
    b.drawImage(this.mask, 0, 0, W, H);
    b.globalCompositeOperation = 'source-in';
    b.drawImage(photo, 0, 0, W, H);
    ctx.drawImage(this.buf, 0, 0, W, H);
  }
}
