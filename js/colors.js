import { rgbToLab } from './segment.js';

// 传统色与常见颜料名。每罐颜料按最接近的颜色取一个名字，不重复。
const NAMES = `月白 d6ecf0|天水碧 5aa4ae|霁青 63bbd0|晴山 a3bbdb|碧落 aed0ee|群青 5b7fb8|靛青 177cb0|黛蓝 425066|黛紫 574266|雪青 b0a4e3
丁香 cca4e3|藕荷 d9b8c4|藕色 edd1d8|桃粉 f4b8b0|妃色 e8705a|朱砂 c8553d|赭石 9c5333|驼色 a88462|秋香 c9b037|杏黄 f5a64b|缃色 f0c95c
鹅黄 f5e66e|米汤 eee8cf|牙白 eedeb0|豆绿 b5cc6a|豆青 a3c586|竹青 789262|松花 d3e397|松柏 4f8f6c|艾绿 a4cdb0|石青 7bbfb0|鸭卵青 e0eee8
蟹壳青 bbcdc5|铅白 f0f0f4|玄青 3d3b4f|苍青 7397ab|鸦青 424c50|栗色 60382e|赤金 f2be45|琥珀 ca7a3a|茶色 b35c44|檀色 b36d61|秋色 896c39
苍黄 a29b7c|枯黄 d3b17d|黄栌 e29c55|昏黄 c89b40|棕绿 827100|水绿 d4f2e7|青白 c0ebd7|胭脂 9d3b43|绛紫 8c4356|海棠 d8727c|豆沙 8f5a5c
烟紫 8d7a9b|紫藤 9a86b8|鸽灰 9a9aa0|石绿 5fae93|柳黄 c9d65a|蜜合 dfd0b0|沉香 99806c|紫檀 5c3a3f|灰梅 b58a93|樱草 eaf0a8|黛绿 47675a|暮云 7c84ad`
  .split(/[|\n]/).map((s) => {
    const [name, hex] = s.trim().split(' ');
    const n = parseInt(hex, 16);
    return { name, lab: rgbToLab(n >> 16, (n >> 8) & 255, n & 255) };
  });

export function namePalette(palette) {
  const labs = palette.map((c) => rgbToLab(...c));
  const pairs = [];
  labs.forEach((p, i) => NAMES.forEach((q, j) => pairs.push([Math.hypot((p[0] - q.lab[0]) * 0.8, p[1] - q.lab[1], p[2] - q.lab[2]), i, j])));
  pairs.sort((a, b) => a[0] - b[0]);
  const out = [], used = new Set();
  for (const [, i, j] of pairs) if (!out[i] && !used.has(j)) { out[i] = NAMES[j].name; used.add(j); }
  return out;
}

export const css = (c, a = 1) => `rgb(${c[0]} ${c[1]} ${c[2]} / ${a})`;

// t<0 变深，t>0 变浅
export const shade = (c, t) => c.map((v) => Math.round(t < 0 ? v * (1 + t) : v + (255 - v) * t));

export const lightness = (c) => rgbToLab(...c)[0];
