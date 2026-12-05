// Shared helpers for parsers. Blocks are {start, end, priority} with 0-based
// inclusive line indices.

export const isBlank = (l) => l === undefined || l.trim() === '';

export function countMatches(lines, re, limit = Infinity) {
  let n = 0;
  for (const l of lines) {
    if (re.test(l)) {
      n++;
      if (n >= limit) break;
    }
  }
  return n;
}

export function anyMatch(lines, re) {
  for (const l of lines) if (re.test(l)) return true;
  return false;
}

export function indexOfMatch(lines, re, from = 0) {
  for (let i = from; i < lines.length; i++) if (re.test(lines[i])) return i;
  return -1;
}

// Index of the line before the first blank-blank (two consecutive blank
// lines) at or after `from`, or of the last line.
export function untilBlankBlank(lines, from, max = Infinity) {
  let i = from;
  const stop = Math.min(lines.length - 1, from + max - 1);
  for (; i < stop; i++) {
    if (isBlank(lines[i + 1]) && isBlank(lines[i + 2])) return i;
  }
  return stop;
}

export function trimBlankEnd(lines, start, end) {
  while (end > start && isBlank(lines[end])) end--;
  return end;
}

export const indentOf = (l) => /^\s*/.exec(l)[0].length;

// Line-wise blocks: each matching line (plus `before`/`after` context lines).
export function lineBlocks(lines, re, { before = 0, after = 0, priority = 1 } = {}) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) out.push({ start: Math.max(0, i - before), end: Math.min(lines.length - 1, i + after), priority });
  }
  return out;
}
