// 把一张照片变成一道填色题。
// 纯计算模块：不碰 DOM，浏览器的 Worker 和 Node 都能跑。
//
// 思路：
//   1. 照片 -> Lab，轻微模糊，边界用低频噪声推歪
//   2. 把画面切成一块块不规则的“补丁”，让补丁之间互换一部分平均色 —— 这就是“偏移”，
//      轮廓因此断掉，填完之前很难认出是什么
//   3. k-means 归成 10-20 个颜色，平滑、合并碎块、切开过大的块
//   4. 边界矢量化成平滑曲线，算出每块写数字的位置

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

// 水粉颜料的彩度上限：蓝青色太艳会像荧光笔，暖色可以浓一点
function gouacheCap([L, a, b]) {
  const h = Math.atan2(b, a);
  const cool = Math.max(0, Math.cos(h + 1.9)); // 青到蓝紫
  return (44 - 20 * cool) * (L > 82 ? 1 - (L - 82) / 26 : 1);
}

const dist3 = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

// ---------- 图像小工具 ----------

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

// 不规则的补丁：抖动网格上的 Voronoi，查询坐标再用噪声推歪，边界就像手撕的
function tornCells(W, H, size, warp, seed) {
  const cols = Math.ceil(W / size) + 2;
  const ids = new Int32Array(W * H);
  const f = 1 / (size * 0.7);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = x + warp * (noise2(x * f, y * f, seed + 1) + 0.4 * noise2(x * f * 2.7, y * f * 2.7, seed + 2));
      const py = y + warp * (noise2(x * f, y * f, seed + 3) + 0.4 * noise2(x * f * 2.7, y * f * 2.7, seed + 4));
      const gx = Math.floor(px / size), gy = Math.floor(py / size);
      let best = 1e9, id = 0;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const cx = gx + i, cy = gy + j;
          const qx = (cx + 0.15 + 0.7 * hash2(cx, cy, seed + 5)) * size;
          const qy = (cy + 0.15 + 0.7 * hash2(cx, cy, seed + 6)) * size;
          const d = (qx - px) ** 2 + (qy - py) ** 2;
          if (d < best) { best = d; id = (cy + 2) * (cols + 4) + cx + 2; }
        }
      }
      ids[y * W + x] = id;
    }
  }
  return ids;
}

// ---------- k-means ----------

function kmeans(P, k, rand) {
  const n = P.length;
  const C = [P[Math.floor(rand() * n)].slice()];
  const d2 = new Float64Array(n).fill(Infinity);
  while (C.length < k) {
    const c = C[C.length - 1];
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const d = dist3(P[i], c) ** 2;
      if (d < d2[i]) d2[i] = d;
      sum += d2[i];
    }
    let t = rand() * sum, i = 0;
    while (i < n - 1 && (t -= d2[i]) > 0) i++;
    C.push(P[i].slice());
  }
  for (let it = 0; it < 18; it++) {
    const S = C.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      let b = 0, bd = Infinity;
      for (let j = 0; j < k; j++) {
        const d = (P[i][0] - C[j][0]) ** 2 + (P[i][1] - C[j][1]) ** 2 + (P[i][2] - C[j][2]) ** 2;
        if (d < bd) { bd = d; b = j; }
      }
      const s = S[b];
      s[0] += P[i][0]; s[1] += P[i][1]; s[2] += P[i][2]; s[3]++;
    }
    for (let j = 0; j < k; j++) if (S[j][3]) C[j] = [S[j][0] / S[j][3], S[j][1] / S[j][3], S[j][2] / S[j][3]];
  }
  return C;
}

// ---------- 分块 ----------

// 多数表决平滑：每个颜色的指示图做模糊，取最大者
function smoothLabels(lab, W, H, k, r) {
  const N = W * H, best = new Float32Array(N).fill(-1), out = new Uint8Array(N);
  const ind = new Float32Array(N);
  for (let c = 0; c < k; c++) {
    for (let i = 0; i < N; i++) ind[i] = lab[i] === c ? 1 : 0;
    const b = boxBlur(boxBlur(ind, W, H, r), W, H, r);
    for (let i = 0; i < N; i++) if (b[i] > best[i]) { best[i] = b[i]; out[i] = c; }
  }
  return out;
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

// 把太小、太细的块并进邻居，直到数量合适。返回新的 {comp, color, n}
function mergeSmall(comp, color, W, H, pal, { minArea, minR, target }) {
  let n = color.length;
  for (let round = 0; round < 6; round++) {
    const area = new Float64Array(n), rad = new Float32Array(n);
    const D = distanceMap(comp, W, H);
    for (let i = 0; i < comp.length; i++) {
      area[comp[i]]++;
      if (D[i] > rad[comp[i]]) rad[comp[i]] = D[i];
    }
    const adj = adjacency(comp, W, H, n);
    const parent = Int32Array.from({ length: n }, (_, i) => i);
    const find = (a) => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
    const col = Array.from(color);
    let alive = n, changed = false;

    const absorb = (a, b) => { // a 并入 b
      parent[a] = b; area[b] += area[a]; rad[b] = Math.max(rad[a], rad[b]);
      for (const [c, w] of adj[a]) {
        if (c === b) continue;
        adj[c].delete(a);
        adj[b].set(c, (adj[b].get(c) || 0) + w);
        adj[c].set(b, (adj[c].get(b) || 0) + w);
      }
      adj[b].delete(a); adj[a].clear();
      alive--; changed = true;
    };
    const eat = (a) => {
      let bb = -1, bs = -Infinity;
      for (const [c, w] of adj[a]) {
        const s = w / (12 + dist3(pal[col[a]], pal[col[c]]));
        if (s > bs) { bs = s; bb = c; }
      }
      if (bb < 0) return;
      absorb(a, bb);
      // 合并后若挨着同色块，也连成一块
      for (const c of [...adj[bb].keys()]) if (col[c] === col[bb] && adj[bb].has(c)) absorb(c, bb);
    };

    const order = [...Array(n).keys()].sort((a, b) => area[a] - area[b]);
    for (const a of order) if (parent[a] === a && (area[a] < minArea || rad[a] < minR)) eat(a);
    if (alive > target) {
      // 二次按面积从小到大，凑到目标数量
      while (alive > target) {
        let s = -1;
        for (let i = 0; i < n; i++) if (parent[i] === i && (s < 0 || area[i] < area[s])) s = i;
        const before = alive;
        eat(s);
        if (alive === before) break;
      }
    }
    const remap = new Int32Array(n).fill(-1), nc = [];
    for (let i = 0; i < comp.length; i++) {
      const r = find(comp[i]);
      if (remap[r] < 0) { remap[r] = nc.length; nc.push(col[r]); }
      comp[i] = remap[r];
    }
    color = nc; n = nc.length;
    if (!changed) break;
  }
  return { comp, color, n };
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
export const DEFAULTS = { colors: 14, regions: 130, drift: 0.5, seed: 8 };

export function buildPuzzle(img, options = {}, onStep = () => {}) {
  const { colors: K, regions, drift, seed } = { ...DEFAULTS, ...options };
  const target = Math.min(MAX_REGIONS, regions); // 说好最多几格，就绝不超过
  const { data, width: W, height: H } = img;
  const N = W * H, rand = mulberry32(seed * 7919 + 13);
  const unit = Math.sqrt(N / (960 * 720)); // 所有尺寸都按画面大小缩放

  onStep('颜色');
  let L = new Float32Array(N), A = new Float32Array(N), B = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const c = rgbToLab(data[4 * i], data[4 * i + 1], data[4 * i + 2]);
    L[i] = c[0]; A[i] = c[1]; B[i] = c[2];
  }
  const br = Math.max(1, Math.round(3 * unit));
  for (let t = 0; t < 2; t++) { L = boxBlur(L, W, H, br); A = boxBlur(A, W, H, br); B = boxBlur(B, W, H, br); }

  // —— 偏移一：边界推歪 ——
  onStep('偏移');
  const amp = 30 * unit * drift, f1 = 1 / (120 * unit), f2 = 1 / (42 * unit);
  const X = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = amp * (noise2(x * f1, y * f1, seed + 11) + 0.5 * noise2(x * f2, y * f2, seed + 12));
    const dy = amp * (noise2(x * f1, y * f1, seed + 13) + 0.5 * noise2(x * f2, y * f2, seed + 14));
    const sx = Math.max(0, Math.min(W - 1, Math.round(x + dx)));
    const sy = Math.max(0, Math.min(H - 1, Math.round(y + dy)));
    const s = sy * W + sx, p = y * W + x;
    X[0][p] = L[s]; X[1][p] = A[s]; X[2][p] = B[s];
  }

  // —— 偏移二：补丁互换平均色 ——
  const cellSize = 118 * unit;
  const cells = tornCells(W, H, cellSize, 34 * unit, seed + 20);
  const stat = new Map();
  for (let i = 0; i < N; i++) {
    let s = stat.get(cells[i]);
    if (!s) stat.set(cells[i], (s = { m: [0, 0, 0], n: 0 }));
    s.m[0] += X[0][i]; s.m[1] += X[1][i]; s.m[2] += X[2][i]; s.n++;
  }
  const list = [...stat.values()];
  for (const s of list) s.m = s.m.map((v) => v / s.n);
  const perm = list.map((_, i) => i);
  for (let i = perm.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  const swap = Math.min(0.92, drift * 0.95), squeeze = 1 - 0.3 * drift;
  list.forEach((s, i) => {
    const o = list[perm[i]].m;
    s.to = s.m.map((v, c) => v + (o[c] - v) * swap * (0.7 + 0.6 * rand()));
    s.to[1] += (rand() - 0.5) * 16 * drift; s.to[2] += (rand() - 0.5) * 16 * drift;
  });
  for (let i = 0; i < N; i++) {
    const s = stat.get(cells[i]);
    for (let c = 0; c < 3; c++) X[c][i] = s.to[c] + (X[c][i] - s.m[c]) * squeeze;
  }

  // —— 归成 K 个颜色 ——
  onStep('归色');
  const samples = [];
  const hop = Math.max(1, Math.floor(N / 9000));
  for (let i = 0; i < N; i += hop) samples.push([X[0][i], X[1][i] * 1.25, X[2][i] * 1.25]);
  const cent = kmeans(samples, K, rand);
  let lab = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    let b = 0, bd = Infinity;
    const l = X[0][i], a = X[1][i] * 1.25, bb = X[2][i] * 1.25;
    for (let j = 0; j < K; j++) {
      const c = cent[j], d = (l - c[0]) ** 2 + (a - c[1]) ** 2 + (bb - c[2]) ** 2;
      if (d < bd) { bd = d; b = j; }
    }
    lab[i] = b;
  }
  const pal = cent.map((c) => [c[0], c[1] / 1.25, c[2] / 1.25]);
  lab = smoothLabels(lab, W, H, K, Math.max(2, Math.round(4 * unit)));
  lab = smoothLabels(lab, W, H, K, Math.max(2, Math.round(4 * unit)));

  // —— 分块 ——
  onStep('分块');
  const minR = 8.5 * unit, minArea = 420 * unit * unit;
  let cc = components(lab, W, H);
  let R = mergeSmall(cc.comp, cc.seeds.map((s) => lab[s]), W, H, pal, { minArea, minR, target: Math.round(target * 0.82) });

  // 太大的块切开，切出来的几片给相近的不同颜色
  const maxArea = Math.max((N / target) * 3.2, 9000 * unit * unit);
  {
    const area = new Float64Array(R.n);
    for (let i = 0; i < N; i++) area[R.comp[i]]++;
    const fine = tornCells(W, H, Math.sqrt(maxArea) * 0.85, 30 * unit, seed + 40);
    const M = 1 << 20;
    const key = new Float64Array(N);
    for (let i = 0; i < N; i++) key[i] = area[R.comp[i]] > maxArea ? R.comp[i] * M + 1 + fine[i] : R.comp[i] * M;
    const c2 = components(key, W, H);
    const color = c2.seeds.map((s) => R.color[R.comp[s]]);
    const big = c2.seeds.map((s) => area[R.comp[s]] > maxArea);
    // 先把切碎的小片并回去，再上色，否则同色片会立刻重新粘上
    const adj = adjacency(c2.comp, W, H, c2.count);
    for (let i = 0; i < c2.count; i++) {
      if (!big[i]) continue;
      const near = new Set([...adj[i].keys()].map((j) => color[j]));
      if (!near.has(color[i])) continue;
      const opts = pal.map((p, j) => j).filter((j) => !near.has(j) && j !== color[i])
        .sort((a, b) => dist3(pal[a], pal[color[i]]) - dist3(pal[b], pal[color[i]]));
      if (opts.length) color[i] = opts[Math.floor(rand() * Math.min(3, opts.length))];
    }
    R = mergeSmall(c2.comp, color, W, H, pal, { minArea, minR, target });
  }

  // —— 偏移三：少数块干脆换个颜色；顺便保证每个颜色都有活干 ——
  const adj = adjacency(R.comp, W, H, R.n);
  const uses = () => { const u = new Array(K).fill(0); R.color.forEach((c) => u[c]++); return u; };
  for (let i = 0; i < R.n; i++) {
    if (rand() > 0.22 * drift) continue;
    const near = new Set([...adj[i].keys()].map((j) => R.color[j]));
    const opts = pal.map((p, j) => j).filter((j) => !near.has(j) && j !== R.color[i])
      .sort((a, b) => dist3(pal[a], pal[R.color[i]]) - dist3(pal[b], pal[R.color[i]])).slice(0, 5);
    if (opts.length) R.color[i] = opts[Math.floor(rand() * opts.length)];
  }
  const floor = Math.min(5, Math.floor(R.n / K / 2));
  for (let c = 0; c < K; c++) {
    for (let u = uses(); u[c] < floor; u = uses()) {
      let bi = -1, bd = Infinity;
      for (let i = 0; i < R.n; i++) {
        if (R.color[i] === c || u[R.color[i]] <= floor + 1) continue;
        if ([...adj[i].keys()].some((j) => R.color[j] === c)) continue;
        const d = dist3(pal[R.color[i]], pal[c]);
        if (d < bd) { bd = d; bi = i; }
      }
      if (bi < 0) break;
      R.color[bi] = c;
    }
  }

  // —— 偏移四：颜料本身也调偏一点 ——
  // 照片里大片的灰褐色直接拿来画会很闷。提亮、提彩，再按深浅把色相拧开：
  // 深的往梅子色和靛蓝走，浅的往杏黄和薄荷走，最后把太像的颜色互相推开。
  const paint = pal.map((p) => {
    const chroma = Math.hypot(p[1], p[2]);
    let h = chroma < 2.5 ? rand() * Math.PI * 2 : Math.atan2(p[2], p[1]);
    const warm = Math.cos(h - 1.1) > 0;
    h += ((p[0] - 58) / 40) * (warm ? 0.75 : -0.6) + (rand() - 0.5) * 0.35;
    const light = 38 + Math.max(0, Math.min(1, (p[0] - 12) / 80)) * 54;
    const c = Math.min(46, 13 + chroma * 1.15) * (light > 86 ? 0.55 : 1);
    return [light, Math.cos(h) * c, Math.sin(h) * c];
  });
  const want = 25 - K * 0.45;
  const tame = (q) => {
    q[0] = Math.min(94, Math.max(34, q[0]));
    const c = Math.hypot(q[1], q[2]), cap = gouacheCap(q);
    if (c > cap) { q[1] *= cap / c; q[2] *= cap / c; }
  };
  paint.forEach(tame);
  for (let it = 0; it < 160; it++) {
    for (let i = 0; i < K; i++) for (let j = i + 1; j < K; j++) {
      const d = dist3(paint[i], paint[j]);
      if (d >= want) continue;
      const push = (want - d) / 6 / Math.max(d, 0.5);
      for (let c = 0; c < 3; c++) {
        const v = (paint[i][c] - paint[j][c] || rand() - 0.5) * push * (c ? 1.1 : 0.7);
        paint[i][c] += v; paint[j][c] -= v;
      }
    }
    paint.forEach(tame);
  }
  // 编号：从冷到暖、从浅到深绕一圈，摆在调色盘上好看
  const hue = (p) => Math.atan2(p[2], p[1]);
  const isGray = (p) => Math.hypot(p[1], p[2]) < 7;
  const order = paint.map((_, i) => i).sort((a, b) => {
    const ga = isGray(paint[a]), gb = isGray(paint[b]);
    if (ga !== gb) return ga ? -1 : 1;
    return ga ? paint[b][0] - paint[a][0] : hue(paint[a]) - hue(paint[b]);
  });
  const rank = new Array(K);
  order.forEach((c, i) => (rank[c] = i));
  const palette = order.map((c) => labToRgb(...paint[c]));

  return describe({ width: W, height: H, labels: Uint16Array.from(R.comp), palette, colors: R.color.map((c) => rank[c]) }, onStep);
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
