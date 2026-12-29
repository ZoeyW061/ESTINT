import { buildPuzzle, describe, unpack } from './segment.js';

self.onmessage = ({ data }) => {
  try {
    const step = (name) => self.postMessage({ step: name });
    const puzzle = data.packed ? describe(unpack(data.packed), step) : buildPuzzle(data.image, data.options, step);
    self.postMessage({ puzzle }, [puzzle.labels.buffer]);
  } catch (e) {
    self.postMessage({ error: String(e && e.message || e) });
  }
};
