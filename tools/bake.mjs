// 把示例照片预先算成一道题，这样打开网页就能画，而且每个人看到的都一样。
// 用法：
//   magick assets/example.jpg -resize 960x960 -depth 8 /tmp/photo.ppm
//   node tools/bake.mjs /tmp/photo.ppm assets/example.json '{"seed":8}'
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
