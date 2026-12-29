import { unpack, buildPuzzle, describe } from './segment.js';

// 出题要用的三件小工具，填色和上传两边共用

const STEPS = { 颜色: '正在看照片', 归色: '正在调颜料', 分块: '正在分格子', 描线: '正在描线稿' };

// msg: {packed} 或 {image, options}
export function askWorker(msg, onStep = () => {}) {
  return new Promise((resolve, reject) => {
    // 有的环境不让开 Worker，那就在页面里直接算，只是会顿一下
    const here = () => setTimeout(() => {
      try { resolve(msg.packed ? describe(unpack(msg.packed)) : buildPuzzle(msg.image, msg.options)); } catch (e) { reject(e); }
    }, 60);
    let w;
    try { w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); } catch { return here(); }
    w.onmessage = ({ data }) => {
      if (data.step) return onStep(STEPS[data.step]);
      w.terminate();
      if (data.error) reject(new Error(data.error)); else resolve(data.puzzle);
    };
    w.onerror = (e) => { e.preventDefault(); w.terminate(); here(); };
    w.postMessage(msg);
  });
}

export const loadImage = (src) => new Promise((ok, no) => {
  const im = new Image();
  im.onload = () => ok(im);
  im.onerror = () => no(new Error('image'));
  im.src = src;
});

export function toCanvas(im, longSide) {
  const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height, k = Math.min(1, longSide / Math.max(w, h));
  const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, 0, 0, c.width, c.height);
  return c;
}
