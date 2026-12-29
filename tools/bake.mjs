// 在电脑上把一张照片算成一道题，放进照片库。用法见 README 的“照片库”。
//   node tools/bake.mjs /tmp/photo.ppm photos/abc123.json
import fs from 'node:fs';
import { buildPuzzle, pack } from '../js/segment.js';

const [, , input, output, opts = '{}'] = process.argv;
const buf = fs.readFileSync(input);
const head = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(buf.subarray(0, 64).toString('latin1'));
if (!head) throw new Error('需要 8 位的 P6 PPM 图片');
const width = +head[1], height = +head[2], data = new Uint8ClampedArray(width * height * 4);
for (let i = 0, o = head[0].length; i < width * height; i++) {
  data[4 * i] = buf[o++]; data[4 * i + 1] = buf[o++]; data[4 * i + 2] = buf[o++]; data[4 * i + 3] = 255;
}
const puzzle = buildPuzzle({ data, width, height }, JSON.parse(opts));
fs.writeFileSync(output, JSON.stringify(pack(puzzle)));
console.log(`${puzzle.regions.length} 块，${puzzle.palette.length} 色 -> ${output}`);
