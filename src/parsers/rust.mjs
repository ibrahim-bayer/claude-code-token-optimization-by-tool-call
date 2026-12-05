// cargo build / cargo test.
import { isBlank } from './util.mjs';

const ERROR_CODE = /^error\[E\d+\]/;
const ERROR = /^error(\[E\d+\])?: /;
const ARROW = /^\s+--> \S+:\d+:\d+/;
const RESULT_FAILED = /^test result: FAILED/;
const STDOUT_SECTION = /^---- .+ stdout ----$/;

export default {
  name: 'rust',
  hint: /\bcargo\b|\brustc\b/,
  detect(lines) {
    let s = 0;
    let err = false;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (ERROR_CODE.test(l) || RESULT_FAILED.test(l)) return 0.9;
      if (ERROR.test(l)) {
        err = true;
        if (lines[i + 1] && ARROW.test(lines[i + 1])) return 0.9;
      }
      if (/^\s+Compiling \S+ v\d/.test(l) || /^error: could not compile/.test(l)) s = Math.max(s, 0.8);
    }
    if (err) s = Math.max(s, 0.5);
    return s;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (ERROR.test(l)) {
        let j = i + 1;
        while (j < lines.length && !isBlank(lines[j]) && !ERROR.test(lines[j])) j++;
        out.push({ start: i, end: j - 1, priority: 1 });
        i = j - 1;
      } else if (STDOUT_SECTION.test(l)) {
        let j = i + 1;
        while (j < lines.length && !isBlank(lines[j]) && !STDOUT_SECTION.test(lines[j])) j++;
        out.push({ start: i, end: j - 1, priority: 1 });
        i = j - 1;
      } else if (/^failures:\s*$/.test(l) && lines[i + 1] && /^\s{4}\S/.test(lines[i + 1])) {
        let j = i + 1;
        while (j < lines.length && /^\s{4}\S/.test(lines[j])) j++;
        out.push({ start: i, end: j - 1, priority: 1 });
        i = j - 1;
      } else if (RESULT_FAILED.test(l)) {
        out.push({ start: i, end: i, priority: 2 });
      }
    }
    return out;
  },
};
