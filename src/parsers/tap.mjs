// TAP (node --test, tap, prove...) and the node:test spec reporter.
import { indentOf, isBlank } from './util.mjs';

const NOT_OK = /^(\s*)not ok \d+/;
const SUMMARY = /^#\s*(fail|pass|tests|cancelled|todo|skipped)\s+\d+\s*$/;
// node:test spec reporter
const SPEC_FAIL = /^\s*✖ /;
const SPEC_SUMMARY = /^ℹ (tests|pass|fail|cancelled|skipped|todo|suites) \d+/;
const SPEC_FAILING_HEADER = /^✖ failing tests:/;

export default {
  name: 'tap',
  hint: /\bnode\b.*--test|\btap\b|\bprove\b/,
  detect(lines) {
    let score = 0;
    let notOk = 0;
    let tapv = false;
    let spec = 0;
    let specFail = 0;
    for (const l of lines) {
      if (/^TAP version \d+/.test(l)) tapv = true;
      else if (NOT_OK.test(l)) notOk++;
      else if (SPEC_SUMMARY.test(l)) spec++;
      else if (SPEC_FAIL.test(l)) specFail++;
    }
    if (tapv) score = 0.7;
    if (notOk) score = Math.max(score, tapv ? 0.95 : 0.75);
    if (spec >= 2) score = Math.max(score, specFail ? 0.85 : 0.6);
    return score;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const m = NOT_OK.exec(l);
      if (m) {
        const ind = m[1].length;
        let end = i;
        // YAML diagnostics: `  ---` ... `  ...` indented under the test line.
        if (lines[i + 1] !== undefined && /^\s*---\s*$/.test(lines[i + 1]) && indentOf(lines[i + 1]) > ind) {
          const yInd = indentOf(lines[i + 1]);
          let j = i + 2;
          for (; j < lines.length; j++) {
            if (indentOf(lines[j]) === yInd && /^\s*\.\.\.\s*$/.test(lines[j])) break;
            if (!isBlank(lines[j]) && indentOf(lines[j]) < yInd) {
              j--;
              break;
            }
          }
          end = Math.min(j, lines.length - 1);
        }
        out.push({ start: i, end, priority: 1 });
        i = end;
        continue;
      }
      if (SPEC_FAILING_HEADER.test(l)) {
        // spec reporter's failure recap: until a blank-blank or the summary
        let j = i + 1;
        while (j < lines.length && !SPEC_SUMMARY.test(lines[j]) && !(isBlank(lines[j]) && isBlank(lines[j + 1]))) j++;
        out.push({ start: i, end: j - 1, priority: 1 });
        i = j - 1;
        continue;
      }
      if (SPEC_FAIL.test(l)) {
        // a failing test in spec output: its indented error lines follow
        const ind = indentOf(l);
        let j = i + 1;
        while (j < lines.length && (isBlank(lines[j]) || indentOf(lines[j]) > ind) && !SPEC_FAIL.test(lines[j]) && j - i < 40) j++;
        while (j - 1 > i && isBlank(lines[j - 1])) j--;
        out.push({ start: i, end: j - 1, priority: 1 });
        continue;
      }
      if (SUMMARY.test(l) && /fail/.test(l)) {
        out.push({ start: i, end: i, priority: 2 });
      } else if (SPEC_SUMMARY.test(l) && /fail/.test(l)) {
        out.push({ start: i, end: i, priority: 2 });
      } else if (/^#\s*pass\s+\d+/.test(l)) {
        out.push({ start: i, end: i, priority: 2 });
      }
    }
    return out;
  },
};
