// 我的画册：只收自己填完的画，记在这台设备的浏览器里。
// 存的只是编号和填色顺序，缩略图每次现画，所以收多少张都不占地方。
import { unpack } from './segment.js';
import { getPuzzle } from './library.js';

const $ = (id) => document.getElementById(id);
const book = $('album'), cache = new Map(); // 编号 -> {packed, 填好的缩略图, 线稿缩略图}
const SIDE = 420;
let turn = 0;

function shrink(from) {
  const k = Math.min(1, SIDE / Math.max(from.width, from.height));
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(from.width * k), height: Math.round(from.height * k) });
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(from, 0, 0, c.width, c.height);
  return c;
}

// outline: 只画线稿。没认领的画只给看线稿，反正抽到的时候已经见过了
function thumb(packed, outline) {
  const { labels, width: W, height: H, palette, colors } = unpack(packed);
  const c = Object.assign(document.createElement('canvas'), { width: W, height: H }), g = c.getContext('2d'), im = g.createImageData(W, H);
  const px = new Uint32Array(im.data.buffer), rgb = ([r, gr, b]) => (255 << 24) | (b << 16) | (gr << 8) | r;
  const paint = colors.map((k) => rgb(palette[k])), line = rgb([118, 115, 126]), white = rgb([255, 255, 255]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, v = labels[i];
    px[i] = !outline ? paint[v] : (x > 1 && labels[i - 2] !== v) || (y > 1 && labels[i - 2 * W] !== v) ? line : white;
  }
  g.putImageData(im, 0, 0);
  return shrink(c);
}

async function picture(pid, outline) {
  if (!cache.has(pid)) cache.set(pid, { packed: await getPuzzle(pid) });
  const e = cache.get(pid), key = outline ? 'line' : 'full';
  e[key] ||= thumb(e.packed, outline);
  return e;
}

// done: [{pid, order}]，old: 有画册之前抽到过、不知道画没画完的编号
export async function openAlbum({ done, old, onOpen, onClaim, onDismiss }) {
  const mine = ++turn, jobs = [];
  const tile = (pid, outline, label, onclick) => {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('aria-label', label);
    b.onclick = () => { const e = cache.get(pid); if (e?.packed) onclick(e.packed); };
    jobs.push([b, pid, outline]);
    return b;
  };
  const close = () => book.close();
  $('album-done').replaceChildren(...[...done].reverse().map((e, i) => tile(e.pid, false, `第 ${done.length - i} 幅画`, (packed) => { close(); onOpen(e, packed); })));
  $('album-old').replaceChildren(...old.map((pid, i) => tile(pid, true, `收进画册：以前抽到的第 ${i + 1} 张`, () => onClaim(pid))));
  $('album-empty').hidden = done.length > 0 || old.length > 0;
  $('album-claim').hidden = !old.length;
  $('album-none').onclick = onDismiss;
  if (!book.open) { book.showModal(); $('album-pages').scrollTop = 0; }
  for (const [b, pid, outline] of jobs) {
    try {
      const e = await picture(pid, outline);
      if (mine !== turn) return;
      b.replaceChildren(e[outline ? 'line' : 'full']);
    } catch { // 照片已经从库里撤回了，或者没网
      cache.delete(pid);
      if (mine !== turn) return;
      b.disabled = true; b.textContent = '打不开';
    }
  }
}

$('album-close').onclick = () => book.close();
