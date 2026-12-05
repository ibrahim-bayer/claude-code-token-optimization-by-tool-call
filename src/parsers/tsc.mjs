// TypeScript compiler (plain and --pretty output).
import { isBlank } from './util.mjs';

const PLAIN = /\(\d+,\d+\): error TS\d+/;
const PRETTY = /:\d+:\d+ - error TS\d+/;
const BARE = /^\s*error TS\d+:/;
const FOUND = /^Found \d+ errors?\b/;

export default {
  name: 'tsc',
  hint: /\btsc\b|\btypecheck\b|\bvue-tsc\b/,
  detect(lines) {
    for (const l of lines) {
      if (PLAIN.test(l) || PRETTY.test(l)) return 0.95;
    }
    for (const l of lines) if (BARE.test(l)) return 0.7;
    return 0;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (FOUND.test(l)) {
        out.push({ start: i, end: i, priority: 2 });
        continue;
      }
      if (!(PLAIN.test(l) || PRETTY.test(l) || BARE.test(l))) continue;
      let end = i;
      if (PRETTY.test(l)) {
        // code frame: blank, `12   code`, `     ~~~`, blank, maybe related info
        let j = i + 1;
        for (; j < lines.length; j++) {
          const n = lines[j];
          if (PRETTY.test(n) || PLAIN.test(n) || FOUND.test(n)) break;
          if (isBlank(n)) {
            if (isBlank(lines[j + 1])) break;
            continue;
          }
          if (/^\S/.test(n) && !/^\d+\s/.test(n) && !/^\s*~/.test(n)) break;
          end = j;
        }
      } else {
        // continuation: indented lines (elaborations of the message)
        let j = i + 1;
        while (j < lines.length && /^\s+\S/.test(lines[j]) && !PLAIN.test(lines[j]) && !BARE.test(lines[j])) {
          end = j;
          j++;
        }
      }
      out.push({ start: i, end, priority: 1 });
      i = end;
    }
    return out;
  },
};
