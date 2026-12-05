// npm / pnpm / yarn error lines (often wrapping another tool's output).

const ERR = /npm ERR!|^npm error\b|ERR_PNPM_|\bELIFECYCLE\b|ERR! code|^error Command failed with exit code|^\s*YN\d{4}: .*(error|failed)/i;

export default {
  name: 'npm-pnpm',
  hint: /\b(npm|pnpm|yarn)\b/,
  detect(lines) {
    let n = 0;
    for (const l of lines) if (ERR.test(l)) n++;
    if (!n) return 0;
    return n >= 2 ? 0.65 : 0.55;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      if (!ERR.test(lines[i])) continue;
      const start = Math.max(0, i - 3);
      const prev = out[out.length - 1];
      if (prev && start <= prev.end + 1) prev.end = i;
      else out.push({ start, end: i, priority: 0.5 });
    }
    return out;
  },
};
