// ESLint stylish formatter: a file header line, then `  line:col  error  msg  rule` rows.

const ROW = /^\s+\d+:\d+\s+(error|warning)\s/;
const ERROR_ROW = /^\s+\d+:\d+\s+error\s/;
const HEADER = /^(?:[A-Za-z]:\\|\/|\.{1,2}\/|[\w@.-]+\/)?[^\s:]+\.[A-Za-z0-9]+$/;
const SUMMARY = /^\s*✖ \d+ problems? \(\d+ errors?, \d+ warnings?\)/;

export default {
  name: 'eslint',
  hint: /\beslint\b|\blint\b/,
  // headers of files that have errors come with the parser blocks; the rest
  // (warning-only files) must not come back through the context fill
  noise: (l) => ROW.test(l) && !ERROR_ROW.test(l) || HEADER.test(l.trim()) && l.trim() === l,
  detect(lines) {
    let rows = 0;
    let headed = false;
    let summary = false;
    for (let i = 0; i < lines.length; i++) {
      if (ERROR_ROW.test(lines[i])) {
        rows++;
        // walk back over rows to the header
        let k = i - 1;
        while (k >= 0 && ROW.test(lines[k])) k--;
        if (k >= 0 && HEADER.test(lines[k].trim())) headed = true;
      }
      if (SUMMARY.test(lines[i])) summary = true;
    }
    if (rows && headed) return 0.9;
    if (summary) return 0.75;
    return 0;
  },
  blocks(lines) {
    const out = [];
    let header = -1;
    let headerEmitted = false;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (SUMMARY.test(l)) {
        // summary and the "potentially fixable" line after it
        const end = lines[i + 1] && /fixable/.test(lines[i + 1]) ? i + 1 : i;
        out.push({ start: i, end, priority: 2 });
        continue;
      }
      if (ROW.test(l)) {
        if (ERROR_ROW.test(l)) {
          if (header >= 0 && !headerEmitted) {
            out.push({ start: header, end: header, priority: 1 });
            headerEmitted = true;
          }
          out.push({ start: i, end: i, priority: 1 });
        }
        continue;
      }
      if (HEADER.test(l.trim()) && l.trim() === l) {
        header = i;
        headerEmitted = false;
      }
    }
    return out;
  },
};
