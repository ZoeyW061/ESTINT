// 所有声音都是现场合成的：刷子的沙沙声，和一点拇指琴。
let ac, out, noise, muted = false, note = 5;
const SCALE = [0, 2, 4, 7, 9];
const hz = (i) => 261.63 * 2 ** (Math.floor(i / 5) + SCALE[((i % 5) + 5) % 5] / 12);

function ready() {
  if (muted) return false;
  if (!ac) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ac = new AC();
    out = ac.createGain(); out.gain.value = 0.5;
    const comp = ac.createDynamicsCompressor();
    out.connect(comp).connect(ac.destination);
    noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ac.state === 'suspended') ac.resume();
  return true;
}

function pluck(i, when = 0, vol = 0.12) {
  const t = ac.currentTime + when, f = hz(i);
  for (const [m, v, len] of [[1, 1, 1.5], [2, 0.22, 0.7], [5.4, 0.1, 0.12]]) {
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = f * m;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol * v, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + len + 0.05);
  }
}

export const sound = {
  get muted() { return muted; },
  set muted(v) { muted = v; if (v && ac) ac.suspend(); },

  brush(ms, passes) {
    if (!ready()) return;
    const t = ac.currentTime, len = ms / 1000;
    const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    s.buffer = noise; s.loop = true;
    f.type = 'bandpass'; f.Q.value = 0.8;
    g.gain.setValueAtTime(0, t);
    const n = Math.max(1, Math.min(9, Math.round(passes)));
    for (let i = 0; i < n; i++) { // 每刷一道，沙一下
      const a = t + (i / n) * len, d = len / n;
      g.gain.linearRampToValueAtTime(0.075, a + d * 0.45);
      g.gain.linearRampToValueAtTime(0.018, a + d);
      f.frequency.setValueAtTime(i % 2 ? 1900 : 2500, a);
    }
    g.gain.linearRampToValueAtTime(0, t + len + 0.08);
    s.connect(f).connect(g).connect(out);
    s.start(t, Math.random()); s.stop(t + len + 0.1);
    note = Math.max(0, Math.min(11, note + [-2, -1, 1, 1, 2][Math.floor(Math.random() * 5)]));
    pluck(note, len * 0.75, 0.07);
  },
  dip() { if (ready()) pluck(3, 0, 0.04); },
  wrong() { if (ready()) { pluck(-6, 0, 0.09); pluck(-7, 0.07, 0.06); } },
  drop() { if (ready()) { pluck(12, 0, 0.06); pluck(14, 0.09, 0.05); } },
  empty() { if (ready()) [5, 7, 9, 12].forEach((n, i) => pluck(n, i * 0.09, 0.1)); },
  finale() { if (ready()) [0, 2, 4, 5, 7, 9, 10, 12, 14, 15].forEach((n, i) => pluck(n, i * 0.32, 0.12)); },
};
