// What a green run still has to say: skipped and retried tests, and warnings.
// signals(text) -> counts. Pure: no I/O.
//
// Test counts come from the runner's own summary lines, never from counting
// test names; several summaries (a workspace run) are added up. A retry is
// counted only when the output says so: Playwright's `flaky`, pytest's `rerun`,
// Vitest's verbose `(retry xN)`. Jest and Vitest's default reporter print
// nothing about a retry that passed.
import { toLines } from './clean.mjs';

// `pnpm -r` and turbo put `libs/a test: ` or `@x/a:test: ` before each line.
// The first word must be a path, or the second a script name: `test result:`
// and `(node:1) DeprecationWarning:` are output, not a prefix.
const PREFIX = /^(?:(?:\.|[@\w.-]+(?:\/[@\w.-]+)+) [\w:.-]+\$? ?: |[@\w.-]+ (?:test|lint|build|check|type-?check)[\w:.-]*\$? ?: |[@\w./-]+:[\w:-]+: )/;

const num = (s, word) => Number(new RegExp(`(\\d+) ${word}`).exec(s)?.[1] ?? 0);

const JEST = /^\s*Tests:\s+((?:\d+ \w+, )*\d+ total)\s*$/;
const VITEST = /^\s*Tests\s+(\d+ [a-z ]+?(?: \| \d+ [a-z ]+?)*|no tests)\s+\(\d+\)\s*$/;
const NODE = /^(?:# |ℹ )(tests|pass|skipped|skip|todo) +(\d+)\s*$/;
const PLAYWRIGHT_RUN = /^\s*Running \d+ tests? using \d+ workers?|^\s+\d+ passed \([\d.]+(?:ms|s|m|h)\)\s*$/;
const PLAYWRIGHT = /^ {2}(\d+) (passed|flaky|skipped|did not run)(?: \([\d.]+(?:ms|s|m|h)\))?\s*$/;
const PYTEST = /^(?:=+ )?((?:\d+ (?:passed|failed|skipped|deselected|xfailed|xpassed|warnings?|errors?|rerun)(?:, )?)+) in [\d.]+s(?: \([\d:]+\))?(?: =+)?\s*$/;
const MOCHA = /^ {2}(\d+) (passing|pending)(?: \([\d.]+\w+\))?\s*$/;
const CARGO = /^test result: \w+\. (\d+) passed; \d+ failed; (\d+) ignored;/;
const RSPEC = /^(\d+) examples?, (\d+) failures?(?:, (\d+) pending)?/;
const GO = /^\s*--- (PASS|SKIP): /;
const VITEST_RETRY = /\(retry x\d+\)/;

const ESLINT = /^✖ \d+ problems? \(\d+ errors?, (\d+) warnings?\)/;
const ESLINT_UNIX = /^(\d+) problems?$/;
// A line that is a warning, not one that merely mentions the word (a test name,
// a file called warnings.mjs).
const WARNING_LINE = [
  /^\s*(?:\(node:\d+\)\s*)?(?:\[[\w .-]+\]\s*)?(?:npm )?(?:warn|warning)(?=[\s:\[(]|$)/i,
  /^\s*(?:\[warn(?:ing)?\]|⚠|console\.warn\b|╭ Warning\b)/i,
  /^\s*(?:\(node:\d+\)\s*)?(?:\[[\w .-]+\]\s*)?\w*Warning:/,
  /:\s*warning(?: [A-Z]+\d+)?:|\bwarning TS\d+/,
  /\sWARN\s+\[/,
];

export function signals(text) {
  const s = { tests: false, passed: 0, skipped: 0, todo: 0, retried: 0, warnings: 0 };
  if (!text) return s;
  const lines = toLines(text).map((l) => l.replace(PREFIX, ''));
  const playwright = lines.some((l) => PLAYWRIGHT_RUN.test(l));
  const nodeSummary = lines.some((l) => /^(?:# |ℹ )pass +\d+\s*$/.test(l));
  const add = (counts) => {
    s.tests = true;
    for (const [k, v] of Object.entries(counts)) s[k] += v;
  };
  for (const l of lines) {
    let m;
    if ((m = JEST.exec(l)) || (m = VITEST.exec(l))) {
      add({ passed: num(m[1], 'passed'), skipped: num(m[1], 'skipped'), todo: num(m[1], 'todo') });
    } else if (nodeSummary && (m = NODE.exec(l))) {
      const key = { pass: 'passed', skipped: 'skipped', skip: 'skipped', todo: 'todo' }[m[1]];
      add(key ? { [key]: Number(m[2]) } : {});
    } else if (playwright && (m = PLAYWRIGHT.exec(l))) {
      const n = Number(m[1]);
      // a flaky test passed, on a later try
      if (m[2] === 'flaky') add({ passed: n, retried: n });
      else add(m[2] === 'passed' ? { passed: n } : { skipped: n });
    } else if ((m = PYTEST.exec(l))) {
      add({ passed: num(m[1], 'passed'), skipped: num(m[1], 'skipped'), retried: num(m[1], 'rerun') });
      s.warnings += num(m[1], 'warning');
    } else if ((m = MOCHA.exec(l))) {
      add(m[2] === 'passing' ? { passed: Number(m[1]) } : { skipped: Number(m[1]) });
    } else if ((m = CARGO.exec(l))) {
      add({ passed: Number(m[1]), skipped: Number(m[2]) });
    } else if ((m = RSPEC.exec(l))) {
      add({ passed: Number(m[1]) - Number(m[2]) - Number(m[3] ?? 0), skipped: Number(m[3] ?? 0) });
    } else if ((m = GO.exec(l))) {
      add(m[1] === 'PASS' ? { passed: 1 } : { skipped: 1 });
    } else if (VITEST_RETRY.test(l)) {
      s.retried += 1;
    } else if ((m = ESLINT.exec(l.trim())) || (m = ESLINT_UNIX.exec(l.trim()))) {
      s.warnings += Number(m[1]);
    } else {
      // the TAP reporter writes a test file's stderr as `# (node:1) Warning: …`
      const said = nodeSummary ? l.replace(/^# /, '') : l;
      if (WARNING_LINE.some((re) => re.test(said))) s.warnings += 1;
    }
  }
  return s;
}

// `42 passed, 3 skipped, 1 retried, 2 warnings`. A test run always says how
// many passed, so `0 passed` is never silent.
export function signalText(s) {
  const parts = [];
  if (s.tests) parts.push(`${s.passed} passed`);
  if (s.skipped) parts.push(`${s.skipped} skipped`);
  if (s.todo) parts.push(`${s.todo} todo`);
  if (s.retried) parts.push(`${s.retried} retried`);
  if (s.warnings) parts.push(`${s.warnings} warning${s.warnings === 1 ? '' : 's'}`);
  return parts.join(', ');
}

// True when a bare `0` would hide something.
export const needsAttention = (s) => !!(s.skipped || s.todo || s.retried || s.warnings || (s.tests && !s.passed));
