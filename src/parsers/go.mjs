// go test / go build.
import { isBlank } from './util.mjs';

const FAIL_TEST = /^\s*--- FAIL: /;
const FAIL_PKG = /^FAIL\t|^FAIL$|^FAIL\s+\S+\s+[\d.]+s/;
const PANIC = /^panic: /;
const BUILD_ERR = /^\S+\.go:\d+:\d+: /;

export default {
  name: 'go',
  hint: /\bgo\s+(test|build|vet|run)\b/,
  detect(lines) {
    let s = 0;
    for (const l of lines) {
      if (FAIL_TEST.test(l) || PANIC.test(l)) return 0.9;
      if (FAIL_PKG.test(l)) s = Math.max(s, 0.8);
      else if (BUILD_ERR.test(l)) s = Math.max(s, 0.7);
    }
    return s;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (FAIL_TEST.test(l)) {
        // with -v the test's own log lines come before the --- FAIL line
        let start = i;
        while (start > 0 && /^\s{4}\S/.test(lines[start - 1]) && i - start < 20) start--;
        let end = i;
        const ind = /^\s*/.exec(l)[0].length;
        while (end + 1 < lines.length && /^\s+\S/.test(lines[end + 1]) && /^\s*/.exec(lines[end + 1])[0].length > ind && end - i < 40) end++;
        out.push({ start, end, priority: 1 });
        i = end;
      } else if (PANIC.test(l)) {
        // panic message, the goroutine header and the first frames
        let end = i;
        let frames = 0;
        for (let j = i + 1; j < lines.length && frames < 8; j++) {
          if (isBlank(lines[j]) && end > i + 1 && frames > 0) break;
          end = j;
          if (/^\s+\S/.test(lines[j])) frames++;
        }
        out.push({ start: i, end, priority: 1.5 });
        i = end;
      } else if (BUILD_ERR.test(l)) {
        out.push({ start: i > 0 && /^# /.test(lines[i - 1]) ? i - 1 : i, end: i, priority: 1 });
      } else if (FAIL_PKG.test(l)) {
        out.push({ start: i, end: i, priority: 2 });
      }
    }
    return out;
  },
};
