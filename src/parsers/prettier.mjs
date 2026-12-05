// prettier --check: the `[warn] <file>` list and `[error]` syntax errors.

const WARN_FILE = /^\[warn\] (?!Code style issues)\S/;
const ERROR = /^\[error\] /;
const SUMMARY = /^\[warn\] Code style issues|^All matched files use Prettier/;

export default {
  name: 'prettier',
  hint: /\bprettier\b/,
  detect(lines) {
    let s = 0;
    for (const l of lines) {
      if (SUMMARY.test(l)) return 0.85;
      if (/^Checking formatting\.\.\./.test(l)) s = Math.max(s, 0.6);
      if (ERROR.test(l) && s) s = 0.8;
    }
    return s;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (SUMMARY.test(l)) out.push({ start: i, end: i, priority: 2 });
      else if (WARN_FILE.test(l) || ERROR.test(l)) {
        let j = i;
        const re = ERROR.test(l) ? ERROR : WARN_FILE;
        while (j + 1 < lines.length && re.test(lines[j + 1])) j++;
        // keep the `Checking formatting...` banner that introduces the list
        const start = i > 0 && /^Checking formatting/.test(lines[i - 1]) ? i - 1 : i;
        out.push({ start, end: j, priority: 1 });
        i = j;
      }
    }
    return out;
  },
};
