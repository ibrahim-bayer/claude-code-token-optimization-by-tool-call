// next build failures.
import { untilBlankBlank, trimBlankEnd } from './util.mjs';

const MARKER = /Failed to compile|Type error:|Build error occurred|Module not found:|Error occurred prerendering page/;
const LOCATION = /^\.?\.?\/?[\w@[\]().\/-]+\.\w+:\d+(:\d+)?\s*$/;

export default {
  name: 'nextjs-build',
  hint: /\bnext\s+build\b|\bnext\b/,
  detect(lines) {
    let s = 0;
    for (const l of lines) {
      if (/Failed to compile|Build error occurred/.test(l)) return 0.9;
      if (/^Type error:|Error occurred prerendering page/.test(l)) s = 0.8;
      else if (/Type error:/.test(l)) s = Math.max(s, 0.6);
    }
    return s;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      if (!MARKER.test(lines[i])) continue;
      let start = i;
      if (i > 0 && LOCATION.test(lines[i - 1])) start = i - 1;
      let end = untilBlankBlank(lines, i, 25);
      end = trimBlankEnd(lines, i, end);
      out.push({ start, end, priority: 1 });
      i = end;
    }
    return out;
  },
};
