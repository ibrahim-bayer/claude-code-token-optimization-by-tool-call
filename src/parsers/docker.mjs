// docker build (BuildKit) failures.

const FENCE = /^-{6}\s*$/;
const ERROR_LINE = /^ERROR:|^ERROR \[|failed to solve|^error: failed to/i;

export default {
  name: 'docker',
  hint: /\bdocker\b|\bbuildx\b|\bpodman\b/,
  detect(lines) {
    let s = 0;
    let fence = 0;
    for (const l of lines) {
      if (/failed to solve|^ERROR \[/.test(l)) return 0.9;
      if (FENCE.test(l)) fence++;
      if (/^#\d+ \[/.test(l)) s = Math.max(s, 0.4);
    }
    if (fence >= 2 && s) s = 0.7;
    return s;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (FENCE.test(l)) {
        let j = i + 1;
        while (j < lines.length && !FENCE.test(lines[j]) && j - i < 60) j++;
        if (j < lines.length && FENCE.test(lines[j])) {
          out.push({ start: i, end: j, priority: 1 });
          i = j;
          continue;
        }
      }
      if (ERROR_LINE.test(l)) out.push({ start: i, end: i, priority: 1 });
    }
    return out;
  },
};
