import { rgbToLab } from './segment.js';

export const css = (c, a = 1) => `rgb(${c[0]} ${c[1]} ${c[2]} / ${a})`;

// t<0 变深，t>0 变浅
export const shade = (c, t) => c.map((v) => Math.round(t < 0 ? v * (1 + t) : v + (255 - v) * t));

export const lightness = (c) => rgbToLab(...c)[0];
