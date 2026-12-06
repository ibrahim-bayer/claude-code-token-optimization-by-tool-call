// Jest and Vitest (default reporters).
import { isBlank } from './util.mjs';

// Failing test headers
const JEST_BULLET = /^\s*● .*›|^\s*● Test suite failed to run|^\s*● [^\n]*\S\s*$/;
const BULLET_NOT_TEST = /^\s*● (Validation (Warning|Error)|Deprecation Warning|Console)/i;
const FAIL_FILE = /^\s*FAIL\s+\S/;
const CROSS = /^\s*[×✗✕]\s+\S/;
const VITEST_FAILED_TESTS = /^\s*⎯+\s*Failed (Tests?|Suites?) \d+\s*⎯+/;
const VITEST_ERRORS = /^\s*⎯+\s*(Unhandled Errors?|Unhandled Rejection)/;
const VITEST_SEP = /^\s*⎯{3,}.*$/;
// vitest file line with failures: ` ❯ src/a.test.ts (28 tests | 1 failed) 62ms`
const VITEST_FILE_FAIL = /^\s*❯ .*\(\d+ tests?\b.*\d+ failed\)/;
const VITEST_FILE = /^\s*[❯✓] .*\(\d+ tests?\b/;

// Other test headers that end a failing block
const PASS_LINE = /^\s*(✓|√|✔|○|↓)\s+\S|^\s*PASS\s+\S/;

const SUMMARY = /^\s*(Tests?:|Test Suites:|Test Files\s|Tests\s+\d|Snapshots:|Suites:|Errors\s+\d)/;
const SUMMARY_FAIL = /failed|\bfail\b|error/i;

function isFailHeader(l) {
  if (BULLET_NOT_TEST.test(l)) return false;
  return JEST_BULLET.test(l) || FAIL_FILE.test(l) || CROSS.test(l) || VITEST_FILE_FAIL.test(l) || VITEST_FAILED_TESTS.test(l) || VITEST_ERRORS.test(l);
}

function isHeader(l) {
  return isFailHeader(l) || PASS_LINE.test(l) || VITEST_FILE.test(l) || /^\s*● /.test(l) || SUMMARY.test(l);
}

export default {
  name: 'jest-vitest',
  // passing tests and files: never worth context next to a failure
  noise: (l) => PASS_LINE.test(l),
  hint: /\b(jest|vitest)\b/,
  detect(lines) {
    let bullet = 0;
    let failFile = 0;
    let cross = 0;
    let summary = 0;
    let summaryFail = 0;
    let pass = 0;
    let fileFail = 0;
    for (const l of lines) {
      if (PASS_LINE.test(l)) pass++;
      if (VITEST_FILE_FAIL.test(l)) fileFail++;
      if (/^\s*● .*›|^\s*● Test suite failed to run/.test(l)) bullet++;
      else if (FAIL_FILE.test(l)) failFile++;
      else if (CROSS.test(l)) cross++;
      if (SUMMARY.test(l)) {
        summary++;
        if (SUMMARY_FAIL.test(l)) summaryFail++;
      } else if (VITEST_FAILED_TESTS.test(l)) summaryFail++;
    }
    let s = 0;
    if (summaryFail) s = 0.85;
    else if (summary >= 2) s = 0.6;
    if (bullet && (failFile || summary)) s = Math.max(s, 0.9);
    else if (bullet) s = Math.max(s, 0.7);
    if (failFile && (cross || summary)) s = Math.max(s, 0.85);
    else if (failFile) s = Math.max(s, 0.55);
    if (cross >= 1 && summary) s = Math.max(s, 0.8);
    if (fileFail) s = Math.max(s, 0.8);
    if (cross >= 1 && pass >= 1) s = Math.max(s, 0.7);
    return s;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (SUMMARY.test(l)) {
        out.push({ start: i, end: i, priority: 2 });
        continue;
      }
      if (!isFailHeader(l)) continue;
      if (VITEST_FAILED_TESTS.test(l) || VITEST_ERRORS.test(l)) {
        out.push({ start: i, end: i, priority: 1 });
        continue;
      }
      // From the header to the next test header, vitest separator, or blank-blank.
      // (A `FAIL file` line directly followed by a test header is a one-liner.)
      // A failure ends at the first blank line after its stack frames (what
      // follows is console output of other tests).
      let j = i + 1;
      let sawFrame = false;
      for (; j < lines.length; j++) {
        if (isHeader(lines[j]) || VITEST_SEP.test(lines[j])) break;
        if (isBlank(lines[j]) && (isBlank(lines[j + 1]) || sawFrame)) break;
        if (/^\s+at\s|^\s*❯ \S+:\d+:\d+/.test(lines[j])) sawFrame = true;
      }
      let end = j - 1;
      while (end > i && isBlank(lines[end])) end--;
      out.push({ start: i, end, priority: 1 });
    }
    return out;
  },
};
