// 把一张照片变成一道填色题。
// 纯计算模块：不碰 DOM，浏览器的 Worker 和 Node 都能跑。
//
// 目标：用不超过 150 个大大小小的色块，尽量忠实地拼出这张照片。
//   1. 抹平：Kuwahara 滤波，把毛发、树叶这类细纹理抹成一片片平整的颜色，边缘保持锐利
//   2. 打碎：切成几千个贴着边缘的小碎块（SNIC 超像素）
//   3. 合并：每次合并“对画面影响最小”的一对邻居。平坦的天空很快并成大块，轮廓和细节留到最后
//   4. 调色：从剩下的块里归纳出 10-20 种颜料，再带着颜料继续合并到目标格数
//   5. 修边：把锯齿和毛刺抚平，矢量化成平滑曲线，算出每块写数字的位置

// ---------- 随机数与噪声 ----------

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x, y, s) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function noise2(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, s), b = hash2(xi + 1, yi, s);
  const c = hash2(xi, yi + 1, s), d = hash2(xi + 1, yi + 1, s);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

// ---------- 颜色 ----------

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
const labF = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

export function rgbToLab(r, g, b) {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const x = labF((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = labF(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = labF((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function labToRgb(L, a, b) {
  const y = (L + 16) / 116, x = a / 500 + y, z = y - b / 200;
  const g = (t) => (t * t * t > 0.008856 ? t * t * t : (t - 16 / 116) / 7.787);
  const X = g(x) * 0.95047, Y = g(y), Z = g(z) * 1.08883;
  const c = [
    X * 3.2406 - Y * 1.5372 - Z * 0.4986,
    -X * 0.9689 + Y * 1.8758 + Z * 0.0415,
    X * 0.0557 - Y * 0.204 + Z * 1.057,
  ];
  return c.map((v) => {
    v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(v * 255)));
  });
}

const dist2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;

// ---------- 抹平 ----------

function boxBlur(src, W, H, r) {
  const tmp = new Float32Array(W * H), out = new Float32Array(W * H);
  const n = 2 * r + 1;
  for (let y = 0; y < H; y++) {
    const o = y * W;
    let s = src[o] * (r + 1);
    for (let i = 1; i <= r; i++) s += src[o + Math.min(i, W - 1)];
    for (let x = 0; x < W; x++) {
      tmp[o + x] = s / n;
      s += src[o + Math.min(x + r + 1, W - 1)] - src[o + Math.max(x - r, 0)];
    }
  }
  for (let x = 0; x < W; x++) {
    let s = tmp[x] * (r + 1);
    for (let i = 1; i <= r; i++) s += tmp[Math.min(i, H - 1) * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = s / n;
      s += tmp[Math.min(y + r + 1, H - 1) * W + x] - tmp[Math.max(y - r, 0) * W + x];
    }
  }
  return out;
}

// 每个像素看左上、右上、左下、右下四个小窗，取颜色最均匀的那个窗的平均色。
// 块内被抹平，跨过边缘的窗永远不会被选中，所以轮廓不糊。
function kuwahara(X, W, H, r) {
  const N = W * H, h = Math.max(1, Math.round(r / 2));
  const mean = X.map((c) => boxBlur(c, W, H, h));
  const va = new Float32Array(N);
  X.forEach((c, k) => {
    const sq = new Float32Array(N);
    for (let i = 0; i < N; i++) sq[i] = c[i] * c[i];
    const m2 = boxBlur(sq, W, H, h);
    for (let i = 0; i < N; i++) va[i] += m2[i] - mean[k][i] ** 2;
  });
  const out = X.map(() => new Float32Array(N));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let best = Infinity, b = 0;
    for (let q = 0; q < 4; q++) {
      const px = Math.max(0, Math.min(W - 1, x + (q & 1 ? h : -h))), py = Math.max(0, Math.min(H - 1, y + (q & 2 ? h : -h)));
      const p = py * W + px;
      if (va[p] < best) { best = va[p]; b = p; }
    }
    const i = y * W + x;
    out[0][i] = mean[0][b]; out[1][i] = mean[1][b]; out[2][i] = mean[2][b];
  }
  return out;
}

// ---------- 打碎 ----------

class Heap {
  constructor(cap) { this.k = new Float64Array(cap); this.v = new Int32Array(cap); this.n = 0; }
  push(key, val) {
    if (this.n === this.k.length) {
      const k = new Float64Array(this.n * 2), v = new Int32Array(this.n * 2);
      k.set(this.k); v.set(this.v); this.k = k; this.v = v;
    }
    let i = this.n++;
    const { k, v } = this;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const { k, v } = this, top = v[0];
    this.topKey = k[0];
    const key = k[--this.n], val = v[this.n];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.n) break;
      if (c + 1 < this.n && k[c + 1] < k[c]) c++;
      if (k[c] >= key) break;
      k[i] = k[c]; v[i] = v[c]; i = c;
    }
    k[i] = key; v[i] = val;
    return top;
  }
}

// SNIC：从网格上的种子同时往外长，谁的颜色更接近谁先占
function superpixels(X, W, H, step) {
  const N = W * H, lab = new Int32Array(N).fill(-1), seeds = [];
  for (let y = step / 2; y < H; y += step) for (let x = step / 2; x < W; x += step) seeds.push([x | 0, y | 0]);
  const S = seeds.map(() => [0, 0, 0, 0, 0, 0]);
  const heap = new Heap(N * 2), M = 14 / step, D = [-1, 1, -W, W];
  const cand = []; // 堆里存的是 cand 下标
  const cp = new Int32Array(N * 5), cs = new Int32Array(N * 5);
  let nc = 0;
  seeds.forEach(([x, y], i) => { cp[nc] = y * W + x; cs[nc] = i; heap.push(0, nc++); });
  while (heap.n) {
    const c = heap.pop(), p = cp[c], s = cs[c];
    if (lab[p] >= 0) continue;
    lab[p] = s;
    const q = S[s], x = p % W, y = (p / W) | 0;
    q[0] += X[0][p]; q[1] += X[1][p]; q[2] += X[2][p]; q[3] += x; q[4] += y; q[5]++;
    for (let d = 0; d < 4; d++) {
      if ((d === 0 && x === 0) || (d === 1 && x === W - 1) || (d === 2 && y === 0) || (d === 3 && y === H - 1)) continue;
      const t = p + D[d];
      if (lab[t] >= 0 || nc >= cp.length) continue;
      const n = q[5], tx = t % W, ty = (t / W) | 0;
      const dc = (X[0][t] - q[0] / n) ** 2 + (X[1][t] - q[1] / n) ** 2 + (X[2][t] - q[2] / n) ** 2;
      const ds = (tx - q[3] / n) ** 2 + (ty - q[4] / n) ** 2;
      cp[nc] = t; cs[nc] = s;
      heap.push(dc + ds * M * M, nc++);
    }
  }
  cand.length = 0;
  return { lab, n: seeds.length };
}

// ---------- 合并 ----------

function adjacency(comp, W, H, n) {
  const adj = Array.from({ length: n }, () => new Map());
  const add = (a, b) => {
    adj[a].set(b, (adj[a].get(b) || 0) + 1);
    adj[b].set(a, (adj[b].get(a) || 0) + 1);
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x;
    if (x < W - 1 && comp[p] !== comp[p + 1]) add(comp[p], comp[p + 1]);
    if (y < H - 1 && comp[p] !== comp[p + W]) add(comp[p], comp[p + W]);
  }
  return adj;
}


// 一张“谁挨着谁”的图。合并只改图，最后再一次性写回像素
class Patches {
  constructor(comp, n, X, W, H, weight) {
    Object.assign(this, { comp, W, H, n });
    this.adj = adjacency(comp, W, H, n);
    this.area = new Float64Array(n);
    this.mass = new Float64Array(n); // 加权面积：画面中间的细节更值钱
    this.sum = Array.from({ length: n }, () => [0, 0, 0]);
    for (let i = 0; i < comp.length; i++) {
      const c = comp[i], w = weight[i], s = this.sum[c];
      this.area[c]++; this.mass[c] += w;
      s[0] += X[0][i] * w; s[1] += X[1][i] * w; s[2] += X[2][i] * w;
    }
    this.parent = Int32Array.from({ length: n }, (_, i) => i);
    this.stamp = new Int32Array(n);
    this.alive = n;
  }

  mean(a) { const s = this.sum[a], m = this.mass[a] || 1; return [s[0] / m, s[1] / m, s[2] / m]; }
  find(a) { const p = this.parent; while (p[a] !== a) a = p[a] = p[p[a]]; return a; }
  live() { const out = []; for (let i = 0; i < this.n; i++) if (this.parent[i] === i && this.area[i]) out.push(i); return out; }

  join(a, b) { // a 并入 b
    const { adj, sum } = this;
    this.parent[a] = b; this.area[b] += this.area[a]; this.mass[b] += this.mass[a];
    for (let k = 0; k < 3; k++) sum[b][k] += sum[a][k];
    for (const [c, w] of adj[a]) {
      if (c === b) continue;
      adj[c].delete(a);
      adj[b].set(c, (adj[b].get(c) || 0) + w);
      adj[c].set(b, (adj[c].get(b) || 0) + w);
    }
    adj[b].delete(a); adj[a].clear();
    this.stamp[b]++; this.alive--;
  }

  // 合并后多出来的色差，除以共同边界的长度：边界越长、颜色越近，越该合并
  cost(a, b) {
    const d2 = dist2(this.mean(a), this.mean(b)), m = (this.mass[a] * this.mass[b]) / (this.mass[a] + this.mass[b]);
    return (m * Math.pow(d2 + 0.4, 0.8)) / Math.pow(this.adj[a].get(b), 0.75);
  }

  mergeTo(target) {
    const heap = new Heap(this.n * 8), rec = [];
    const add = (a, b) => { rec.push([a, b, this.stamp[a], this.stamp[b]]); heap.push(this.cost(a, b), rec.length - 1); };
    for (let a = 0; a < this.n; a++) if (this.parent[a] === a) for (const b of this.adj[a].keys()) if (a < b) add(a, b);
    while (this.alive > target && heap.n) {
      const [a, b, sa, sb] = rec[heap.pop()];
      if (this.parent[a] !== a || this.parent[b] !== b || this.stamp[a] !== sa || this.stamp[b] !== sb) continue;
      const [x, y] = this.area[a] < this.area[b] ? [a, b] : [b, a];
      this.join(x, y);
      for (const c of this.adj[y].keys()) add(y, c);
    }
  }

  write() { // 写回像素，并重新编号
    const id = new Int32Array(this.n).fill(-1), keep = [];
    for (let i = 0; i < this.comp.length; i++) {
      const r = this.find(this.comp[i]);
      if (id[r] < 0) { id[r] = keep.length; keep.push(r); }
      this.comp[i] = id[r];
    }
    return keep;
  }
}

// ---------- 调色 ----------

// 加权 k-means：小而醒目的颜色（鹿角、雪、花）也要分到一罐颜料
function mixPaints(points, weights, k, rand) {
  let best = null, bestErr = Infinity;
  const n = points.length;
  k = Math.min(k, n);
  for (let trial = 0; trial < 8; trial++) {
    const C = [points[weights.indexOf(Math.max(...weights))].slice()], d2 = new Float64Array(n).fill(Infinity);
    while (C.length < k) {
      let sum = 0;
      for (let i = 0; i < n; i++) { d2[i] = Math.min(d2[i], dist2(points[i], C[C.length - 1])); sum += d2[i] * weights[i]; }
      if (sum < 1e-6) break;
      let t = rand() * sum, i = 0;
      while (i < n - 1 && (t -= d2[i] * weights[i]) > 0) i++;
      C.push(points[i].slice());
    }
    let err = 0;
    for (let it = 0; it < 24; it++) {
      const S = C.map(() => [0, 0, 0, 0]);
      err = 0;
      for (let i = 0; i < n; i++) {
        const j = nearest(points[i], C), w = weights[i], s = S[j];
        err += dist2(points[i], C[j]) * w;
        s[0] += points[i][0] * w; s[1] += points[i][1] * w; s[2] += points[i][2] * w; s[3] += w;
      }
      S.forEach((s, j) => { if (s[3]) C[j] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
    }
    if (err < bestErr) { bestErr = err; best = C; }
  }
  return best;
}

function nearest(p, C) {
  let b = 0, bd = Infinity;
  for (let j = 0; j < C.length; j++) { const d = dist2(p, C[j]); if (d < bd) { bd = d; b = j; } }
  return b;
}

// 带着颜料继续合并：同色的邻居直接连成一块，其余按“换成同一种颜料要付出多少色差”从小到大合并
function settleColors(G, paints, { target, minArea }) {
  const color = new Map(G.live().map((a) => [a, nearest(G.mean(a), paints)]));
  const fuse = (a) => {
    for (let again = true; again;) {
      again = false;
      for (const b of G.adj[a].keys()) if (color.get(b) === color.get(a)) {
        const [x, y] = G.area[a] < G.area[b] ? [a, b] : [b, a];
        G.join(x, y); color.delete(x); a = y; again = true;
        break;
      }
    }
    return a;
  };
  for (const a of G.live()) if (G.parent[a] === a) fuse(a);
  const err = (a, c) => G.mass[a] * dist2(G.mean(a), paints[c]);
  const plan = (a, b) => {
    let c = 0, e = Infinity;
    for (let j = 0; j < paints.length; j++) { const v = err(a, j) + err(b, j); if (v < e) { e = v; c = j; } }
    return [(e - err(a, color.get(a)) - err(b, color.get(b)) + 1) / Math.pow(G.adj[a].get(b), 0.75), c];
  };
  for (;;) {
    const live = G.live(), small = live.filter((a) => G.area[a] < minArea).sort((p, q) => G.area[p] - G.area[q]);
    if (live.length <= 1 || (!small.length && live.length <= target)) break;
    let best = Infinity, A = -1, B = -1, C = 0;
    for (const a of small.length ? [small[0]] : live) for (const b of G.adj[a].keys()) {
      if (!small.length && b < a) continue;
      const [v, c] = plan(a, b);
      if (v < best) { best = v; A = a; B = b; C = c; }
    }
    if (A < 0) break;
    const [x, y] = G.area[A] < G.area[B] ? [A, B] : [B, A];
    G.join(x, y); color.delete(x); color.set(y, C);
    fuse(y);
  }
  return color;
}

// ---------- 修边 ----------

// 边界上的像素重新选边站：既看颜色像谁，也看周围多数是谁。几轮下来毛刺就没了
function tidyEdges(comp, colors, X, W, H, rounds, lambda) {
  const D = [-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1];
  for (let t = 0; t < rounds; t++) for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const p = y * W + x, me = comp[p];
    if (comp[p - 1] === me && comp[p + 1] === me && comp[p - W] === me && comp[p + W] === me) continue;
    let best = Infinity, pick = me;
    for (let d = -1; d < 4; d++) {
      const c = d < 0 ? me : comp[p + D[d]];
      if (d >= 0 && c === me) continue;
      const q = colors[c];
      let e = Math.min(500, (X[0][p] - q[0]) ** 2 + (X[1][p] - q[1]) ** 2 + (X[2][p] - q[2]) ** 2);
      for (let k = 0; k < 8; k++) if (comp[p + D[k]] !== c) e += k < 4 ? lambda : lambda * 0.7;
      if (e < best) { best = e; pick = c; }
    }
    comp[p] = pick;
  }
}

// 把锯齿磨圆：每块的形状稍微糊开一点，每个像素归给最“浓”的那一块
function roundEdges(comp, n, W, H, r) {
  const box = Array.from({ length: n }, () => [W, H, 0, 0]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const b = box[comp[y * W + x]];
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  }
  const best = new Float32Array(W * H), out = Int32Array.from(comp);
  box.forEach(([x0, y0, x1, y1], id) => {
    if (x1 < x0) return;
    x0 = Math.max(0, x0 - 2 * r); y0 = Math.max(0, y0 - 2 * r); x1 = Math.min(W - 1, x1 + 2 * r); y1 = Math.min(H - 1, y1 + 2 * r);
    const w = x1 - x0 + 1, h = y1 - y0 + 1, a = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (comp[(y + y0) * W + x + x0] === id) a[y * w + x] = 1;
    const b = boxBlur(boxBlur(a, w, h, r), w, h, r);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = (y + y0) * W + x + x0, v = b[y * w + x];
      if (v > best[p]) { best[p] = v; out[p] = id; }
    }
  });
  comp.set(out);
}

// key 相同且四邻接的像素归为一块
function components(key, W, H) {
  const N = W * H, comp = new Int32Array(N).fill(-1), stack = new Int32Array(N);
  const seeds = [];
  for (let s = 0; s < N; s++) {
    if (comp[s] >= 0) continue;
    const id = seeds.length, v = key[s];
    seeds.push(s);
    let top = 0;
    stack[top++] = s; comp[s] = id;
    while (top) {
      const p = stack[--top], x = p % W;
      if (x > 0 && comp[p - 1] < 0 && key[p - 1] === v) { comp[p - 1] = id; stack[top++] = p - 1; }
      if (x < W - 1 && comp[p + 1] < 0 && key[p + 1] === v) { comp[p + 1] = id; stack[top++] = p + 1; }
      if (p >= W && comp[p - W] < 0 && key[p - W] === v) { comp[p - W] = id; stack[top++] = p - W; }
      if (p < N - W && comp[p + W] < 0 && key[p + W] === v) { comp[p + W] = id; stack[top++] = p + W; }
    }
  }
  return { comp, count: seeds.length, seeds };
}

// 到最近“别的块”的距离（倒角距离，够用了），画面边缘也算边界
function distanceMap(comp, W, H) {
  const D = new Float32Array(W * H), S2 = Math.SQRT2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x, v = comp[p];
    if (x === 0 || y === 0 || x === W - 1 || y === H - 1) { D[p] = 0.5; continue; }
    let d = 1e6;
    d = Math.min(d, comp[p - 1] === v ? D[p - 1] + 1 : 0.5, comp[p - W] === v ? D[p - W] + 1 : 0.5,
      comp[p - W - 1] === v ? D[p - W - 1] + S2 : 0.7, comp[p - W + 1] === v ? D[p - W + 1] + S2 : 0.7);
    D[p] = d;
  }
  for (let y = H - 2; y > 0; y--) for (let x = W - 2; x > 0; x--) {
    const p = y * W + x, v = comp[p];
    D[p] = Math.min(D[p], comp[p + 1] === v ? D[p + 1] + 1 : 0.5, comp[p + W] === v ? D[p + W] + 1 : 0.5,
      comp[p + W + 1] === v ? D[p + W + 1] + S2 : 0.7, comp[p + W - 1] === v ? D[p + W - 1] + S2 : 0.7);
  }
  return D;
}

// ---------- 矢量化 ----------

// 沿像素边走出每条“两块之间”的边界线，相邻两块共用同一条线，平滑后不会裂缝
function traceChains(comp, W, H) {
  const VW = W + 1;
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? -1 : comp[y * W + x]);
  // 每个格点向右/向下的边是否为边界
  const right = new Uint8Array(VW * (H + 1)), down = new Uint8Array(VW * (H + 1));
  for (let y = 0; y <= H; y++) for (let x = 0; x <= W; x++) {
    const v = y * VW + x;
    if (x < W && at(x, y - 1) !== at(x, y)) right[v] = 1;
    if (y < H && at(x - 1, y) !== at(x, y)) down[v] = 1;
  }
  const deg = (v) => {
    const x = v % VW, y = (v / VW) | 0;
    return right[v] + down[v] + (x > 0 ? right[v - 1] : 0) + (y > 0 ? down[v - VW] : 0);
  };
  const isCorner = (v) => v === 0 || v === W || v === H * VW || v === H * VW + W;
  const isNode = (v) => { const d = deg(v); return (d !== 0 && d !== 2) || isCorner(v); };
  const usedR = new Uint8Array(right.length), usedD = new Uint8Array(down.length);
  // 方向 0右 1下 2左 3上
  const edgeFree = (v, d) => {
    const x = v % VW, y = (v / VW) | 0;
    if (d === 0) return right[v] && !usedR[v];
    if (d === 1) return down[v] && !usedD[v];
    if (d === 2) return x > 0 && right[v - 1] && !usedR[v - 1];
    return y > 0 && down[v - VW] && !usedD[v - VW];
  };
  const take = (v, d) => {
    if (d === 0) { usedR[v] = 1; return v + 1; }
    if (d === 1) { usedD[v] = 1; return v + VW; }
    if (d === 2) { usedR[v - 1] = 1; return v - 1; }
    usedD[v - VW] = 1; return v - VW;
  };
  const sides = (v, d) => { // 行进方向的 [左, 右]
    const x = v % VW, y = (v / VW) | 0;
    if (d === 0) return [at(x, y - 1), at(x, y)];
    if (d === 1) return [at(x, y), at(x - 1, y)];
    if (d === 2) return [at(x - 1, y), at(x - 1, y - 1)];
    return [at(x - 1, y - 1), at(x, y - 1)];
  };
  const chains = [];
  const walk = (start, d0) => {
    const [L, R] = sides(start, d0);
    const pts = [start];
    let v = take(start, d0);
    pts.push(v);
    while (!isNode(v) && v !== start) {
      let d = 0;
      while (d < 4 && !edgeFree(v, d)) d++;
      if (d === 4) break;
      v = take(v, d);
      pts.push(v);
    }
    const xy = new Float32Array(pts.length * 2);
    pts.forEach((p, i) => { xy[2 * i] = p % VW; xy[2 * i + 1] = (p / VW) | 0; });
    chains.push({ a: start, b: v, L, R, xy, loop: v === start && !isNode(start) });
  };
  for (let v = 0; v < right.length; v++) if (isNode(v)) for (let d = 0; d < 4; d++) if (edgeFree(v, d)) walk(v, d);
  for (let v = 0; v < right.length; v++) for (let d = 0; d < 2; d++) if (edgeFree(v, d)) walk(v, d);
  return chains;
}

function smoothChain(c, W, H) {
  let { xy, loop } = c;
  const n = xy.length / 2;
  if (c.L < 0 || c.R < 0) { // 画框边缘保持笔直
    c.pts = new Float32Array([xy[0], xy[1], xy[2 * n - 2], xy[2 * n - 1]]);
    return;
  }
  let P = xy;
  for (let it = 0; it < 7; it++) {
    const Q = new Float32Array(P);
    for (let i = 0; i < n; i++) {
      let p = i - 1, q = i + 1;
      if (loop) { if (p < 0) p = n - 2; if (q >= n) q = 1; } else if (i === 0 || i === n - 1) continue;
      Q[2 * i] = (P[2 * p] + 2 * P[2 * i] + P[2 * q]) / 4;
      Q[2 * i + 1] = (P[2 * p + 1] + 2 * P[2 * i + 1] + P[2 * q + 1]) / 4;
    }
    P = Q;
  }
  const step = Math.max(1, Math.min(4, Math.floor(n / 4)));
  const out = [];
  for (let i = 0; i < n - 1; i += step) out.push(P[2 * i], P[2 * i + 1]);
  out.push(P[2 * n - 2], P[2 * n - 1]);
  c.pts = new Float32Array(out);
}

// 每块的轮廓 = 若干条边界线首尾相接；正数 i+1 表示正向走第 i 条，负数反向
function stitch(chains, n) {
  const per = Array.from({ length: n }, () => []);
  chains.forEach((c, i) => {
    if (c.L >= 0) per[c.L].push({ from: c.a, to: c.b, ref: i + 1 });
    if (c.R >= 0) per[c.R].push({ from: c.b, to: c.a, ref: -(i + 1) });
  });
  return per.map((edges) => {
    const byFrom = new Map();
    for (const e of edges) (byFrom.get(e.from) || byFrom.set(e.from, []).get(e.from)).push(e);
    const rings = [];
    for (const e0 of edges) {
      if (e0.used) continue;
      const ring = [];
      let e = e0;
      while (e && !e.used) {
        e.used = true; ring.push(e.ref);
        e = (byFrom.get(e.to) || []).find((q) => !q.used);
      }
      rings.push(ring);
    }
    return rings;
  });
}

// ---------- 主流程 ----------

// 再多就累人了
export const MAX_REGIONS = 150;
export const DEFAULTS = { colors: 14, regions: 150, seed: 1 };

// 色相差别比明暗差别更要紧，不然颜料会全被深深浅浅的褐色占走
const HUE = 1.5;
const KUWA = [3, 4, 6];

export function buildPuzzle(img, options = {}, onStep = () => {}) {
  const { colors: K, regions, seed } = { ...DEFAULTS, ...options };
  const target = Math.min(MAX_REGIONS, regions); // 说好最多几格，就绝不超过
  const { data, width: W, height: H } = img;
  const N = W * H, rand = mulberry32(seed * 7919 + 13);
  const unit = Math.sqrt(N / (960 * 720)); // 所有尺寸都按画面大小缩放

  onStep('颜色');
  let X = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  for (let i = 0; i < N; i++) {
    const c = rgbToLab(data[4 * i], data[4 * i + 1], data[4 * i + 2]);
    X[0][i] = c[0]; X[1][i] = c[1] * HUE; X[2][i] = c[2] * HUE;
  }
  for (const r of KUWA) X = kuwahara(X, W, H, Math.max(2, r * unit));

  onStep('分块');
  const weight = new Float32Array(N); // 主角通常靠近中间
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (x / W - 0.5) / 0.42, dy = (y / H - 0.5) / 0.42;
    weight[y * W + x] = 0.55 + 0.9 * Math.exp(-0.5 * (dx * dx + dy * dy));
  }
  const sp = superpixels(X, W, H, Math.max(4, 6.5 * unit));
  let G = new Patches(sp.lab, sp.n, X, W, H, weight);
  G.alive = G.live().length;
  G.mergeTo(target * 4);

  onStep('归色');
  const live = G.live();
  let paints = mixPaints(live.map((a) => G.mean(a)), live.map((a) => Math.pow(G.mass[a], 0.6)), K, rand);
  const minArea = 210 * unit * unit, minR = 5 * unit;
  let color = settleColors(G, paints, { target, minArea });
  let keep = G.write(), comp = G.comp;
  let cols = keep.map((a) => color.get(a));

  // 修边之后可能掉下碎渣、也可能有块变得太细，收拾到干净为止
  for (let pass = 0; pass < 6; pass++) {
    if (pass < 4) {
      if (pass < 2) tidyEdges(comp, cols.map((c) => paints[c]), X, W, H, 5, 30);
      roundEdges(comp, cols.length, W, H, Math.max(1, Math.round((pass ? 2 : 3) * unit)));
    }
    const cc = components(comp, W, H);
    cols = cc.seeds.map((s) => cols[comp[s]]);
    comp = cc.comp;
    G = new Patches(comp, cc.count, X, W, H, weight);
    const D = distanceMap(comp, W, H), rad = new Float32Array(cc.count);
    for (let i = 0; i < N; i++) if (D[i] > rad[comp[i]]) rad[comp[i]] = D[i];
    let thin = 0;
    for (let a = 0; a < cc.count; a++) if (rad[a] < minR && G.area[a] >= minArea) { G.area[a] = minArea * 0.5; thin++; }
    // 沿用已经定下的颜色
    color = settleColors(G, paints, { target, minArea });
    keep = G.write(); comp = G.comp;
    cols = keep.map((a) => color.get(a));
    if (pass >= 3 && !thin) break;
  }

  // 没用上的颜料不摆出来；用上的按实际填色区域重新取一次平均色
  const acc = paints.map(() => [0, 0, 0, 0]);
  for (let i = 0; i < N; i++) { const s = acc[cols[comp[i]]]; s[0] += X[0][i]; s[1] += X[1][i]; s[2] += X[2][i]; s[3]++; }
  const used = acc.map((s, i) => i).filter((i) => acc[i][3]);
  // 颜色照照片来，只把最暗的地方提亮一点点，不然几罐深色看着都像黑的
  const paint = used.map((i) => { const [l, a, b, n] = acc[i]; return [10 + (l / n) * 0.9, (a / n / HUE) * 1.15, (b / n / HUE) * 1.15]; });

  // 编号：从冷到暖绕一圈，灰白在前
  const hue = (p) => Math.atan2(p[2], p[1]), gray = (p) => Math.hypot(p[1], p[2]) < 6;
  const order = paint.map((_, i) => i).sort((a, b) => {
    const ga = gray(paint[a]), gb = gray(paint[b]);
    if (ga !== gb) return ga ? -1 : 1;
    return ga ? paint[b][0] - paint[a][0] : hue(paint[a]) - hue(paint[b]);
  });
  const rank = new Map(order.map((j, i) => [used[j], i]));
  const palette = order.map((j) => labToRgb(...paint[j]));

  return describe({ width: W, height: H, labels: Uint16Array.from(comp), palette, colors: cols.map((c) => rank.get(c)) }, onStep);
}

// 由“哪个像素属于哪块”算出游戏要用的一切：轮廓线、数字位置、大小、朝向
export function describe({ width: W, height: H, labels, palette, colors }, onStep = () => {}) {
  onStep('描线');
  const n = colors.length;
  const D = distanceMap(labels, W, H);
  const regs = colors.map(() => ({ area: 0, r: 0, x: 0, y: 0, x0: W, y0: H, x1: 0, y1: 0, sx: 0, sy: 0, xx: 0, yy: 0, xy: 0 }));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x, g = regs[labels[p]];
    g.area++; g.sx += x; g.sy += y; g.xx += x * x; g.yy += y * y; g.xy += x * y;
    if (D[p] > g.r) { g.r = D[p]; g.x = x + 0.5; g.y = y + 0.5; }
    if (x < g.x0) g.x0 = x; if (x >= g.x1) g.x1 = x + 1;
    if (y < g.y0) g.y0 = y; if (y >= g.y1) g.y1 = y + 1;
  }
  const regions = regs.map((g, i) => {
    const mx = g.sx / g.area, my = g.sy / g.area;
    const cxx = g.xx / g.area - mx * mx, cyy = g.yy / g.area - my * my, cxy = g.xy / g.area - mx * my;
    return { id: i, color: colors[i], area: g.area, r: g.r, x: g.x, y: g.y, box: [g.x0, g.y0, g.x1, g.y1], angle: 0.5 * Math.atan2(2 * cxy, cxx - cyy) };
  });

  const chains = traceChains(labels, W, H);
  for (const c of chains) smoothChain(c, W, H);
  let sum = 2166136261;
  for (let i = 0; i < W * H; i += 17) sum = Math.imul(sum ^ labels[i], 16777619);

  return {
    width: W, height: H, labels, palette, regions,
    chains: chains.map((c) => ({ pts: c.pts, edge: c.L < 0 || c.R < 0 })),
    rings: stitch(chains, n),
    id: (sum >>> 0).toString(36) + '-' + n,
  };
}

// ---------- 预先算好的题目：标签图用游程 + 变长整数压缩 ----------

export function pack(p) {
  const bytes = [];
  const put = (v) => { while (v > 127) { bytes.push((v & 127) | 128); v >>= 7; } bytes.push(v); };
  for (let i = 0; i < p.labels.length;) {
    let j = i + 1;
    while (j < p.labels.length && p.labels[j] === p.labels[i]) j++;
    put(p.labels[i]); put(j - i);
    i = j;
  }
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return { width: p.width, height: p.height, palette: p.palette, colors: p.regions.map((r) => r.color), runs: btoa(s) };
}

export function unpack(j) {
  const s = atob(j.runs), labels = new Uint16Array(j.width * j.height);
  let k = 0, o = 0;
  const get = () => { let v = 0, sh = 0, b; do { b = s.charCodeAt(k++); v |= (b & 127) << sh; sh += 7; } while (b & 128); return v; };
  while (k < s.length) { const v = get(), n = get(); labels.fill(v, o, o + n); o += n; }
  return { ...j, labels };
}
