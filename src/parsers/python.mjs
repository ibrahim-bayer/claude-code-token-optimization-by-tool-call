// Python tracebacks and pytest.
import { isBlank } from './util.mjs';

const TRACEBACK = /^\s*Traceback \(most recent call last\):/;
const EXC_LINE = /^(\w+\.)*\w*(Error|Exception|Exit|Interrupt|Warning|Failure)\b.*|^\w+: .+/;
const FAILURES = /^=+ (FAILURES|ERRORS) =+$/;
const SECTION = /^_{3,} .+ _{3,}$/;
const RULE = /^=+ .* =+$/;
const SUMMARY = /^=+ .*\b(\d+ (failed|passed|errors?|error))\b.* =+$/;
const SHORT_SUMMARY = /^=+ short test summary info =+$/;
const FAILED_LINE = /^(FAILED|ERROR) \S+/;

export default {
  name: 'python',
  hint: /\bpython3?\b|\bpytest\b|\.py\b/,
  detect(lines) {
    let s = 0;
    for (const l of lines) {
      if (TRACEBACK.test(l) || FAILURES.test(l) || SHORT_SUMMARY.test(l)) return 0.9;
      if (/^FAILED \S+::/.test(l)) s = Math.max(s, 0.85);
      else if (/^E\s{3}\S/.test(l)) s = Math.max(s, 0.5);
      else if (/^\w+Error: /.test(l)) s = Math.max(s, 0.3);
    }
    return s;
  },
  blocks(lines) {
    const out = [];
    // the last traceback block
    let lastTb = -1;
    for (let i = 0; i < lines.length; i++) if (TRACEBACK.test(lines[i])) lastTb = i;
    if (lastTb >= 0) {
      let j = lastTb + 1;
      while (j < lines.length && (/^\s/.test(lines[j]) || isBlank(lines[j]))) j++;
      // j is the exception line; include indented continuation after it
      let end = Math.min(j, lines.length - 1);
      while (end + 1 < lines.length && /^\s+\S/.test(lines[end + 1]) && end - j < 10) end++;
      out.push({ start: lastTb, end, priority: 1.5 });
    }
    // pytest failure sections
    let inFailures = false;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (FAILURES.test(l)) {
        inFailures = true;
        continue;
      }
      if (inFailures && SECTION.test(l)) {
        let j = i + 1;
        while (j < lines.length && !SECTION.test(lines[j]) && !RULE.test(lines[j])) j++;
        let end = j - 1;
        while (end > i && isBlank(lines[end])) end--;
        out.push({ start: i, end, priority: 1 });
        i = end;
        continue;
      }
      if (RULE.test(l)) inFailures = false;
      if (SHORT_SUMMARY.test(l)) {
        let j = i + 1;
        while (j < lines.length && FAILED_LINE.test(lines[j])) j++;
        out.push({ start: i, end: j - 1, priority: 2 });
        i = j - 1;
        continue;
      }
      if (SUMMARY.test(l)) out.push({ start: i, end: i, priority: 2 });
      else if (lastTb < 0 && EXC_LINE.test(l) && /^\w+(Error|Exception)\b/.test(l)) out.push({ start: i, end: i, priority: 1 });
    }
    return out;
  },
};
