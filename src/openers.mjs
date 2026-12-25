import lines from './openers.json' with { type: 'json' };
import { randomInt } from 'node:crypto';

export function draw(previous) {
  const valid = (i) => Number.isInteger(i) && i >= 0 && i < lines.length;
  const last = previous?.last;
  const saved = previous?.left;
  let left;
  if (
    Array.isArray(saved) &&
    saved.length &&
    saved.length < lines.length &&
    saved.every(valid) &&
    valid(last) &&
    !saved.includes(last) &&
    new Set(saved).size === saved.length
  ) {
    left = saved.slice();
  } else {
    left = lines.map((_, i) => i);
    for (let i = left.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [left[i], left[j]] = [left[j], left[i]];
    }
    if (left.at(-1) === last) left.reverse();
  }
  const index = left.pop();
  return { line: lines[index], state: { last: index, left } };
}
