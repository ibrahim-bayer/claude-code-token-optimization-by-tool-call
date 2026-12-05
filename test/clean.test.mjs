import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clean, stripAnsi, resolveCR, cutLine, tailLines, headLines } from '../src/clean.mjs';

test('strips CSI color and cursor sequences', () => {
  assert.equal(stripAnsi('\x1b[31mred\x1b[0m \x1b[1;32mbold green\x1b[39;49m'), 'red bold green');
  assert.equal(stripAnsi('a\x1b[2Kb\x1b[1Ac\x1b[?25l'), 'abc');
});

test('strips OSC sequences (BEL and ST terminated) and single-char escapes', () => {
  assert.equal(stripAnsi('\x1b]0;window title\x07hello'), 'hello');
  assert.equal(stripAnsi('\x1b]8;;http://x.test\x1b\\link\x1b]8;;\x1b\\'), 'link');
  assert.equal(stripAnsi('\x1b7saved\x1b8\x1b(B\x1b='), 'saved');
});

test('progress bars resolve to the text after the last bare \\r', () => {
  assert.equal(resolveCR('downloading 10%\rdownloading 50%\rdownloading 100%\ndone'), 'downloading 100%\ndone');
  assert.equal(clean('\x1b[32m[=   ]\r[==  ]\r[====]\x1b[0m\nok'), '[====]\nok');
});

test('\\r\\n is a normal newline', () => {
  assert.equal(clean('line one\r\nline two\r\n'), 'line one\nline two\n');
  assert.equal(clean('a\r\nb\rc\r\nd'), 'a\nc\nd');
});

test('clean keeps lines 1:1 (no duplicate collapse)', () => {
  const input = 'x\nx\nx\n\n\ny\n';
  assert.equal(clean(input), input);
  assert.equal(clean(input).split('\n').length, input.split('\n').length);
});

test('cutLine cuts long lines at 400 chars with a remainder marker', () => {
  const long = 'a'.repeat(450);
  assert.equal(cutLine(long), 'a'.repeat(400) + '…(+50 chars)');
  assert.equal(cutLine('short'), 'short');
});

test('GitLab CI section markers are removed, lines stay 1:1', () => {
  const raw = '\x1b[0Ksection_start:1733400000:step_script\r\x1b[0K\x1b[36;1mExecuting "step_script" stage\x1b[0;m\n$ pnpm test\nFAIL x\n\x1b[0Ksection_end:1733400050:step_script\r\x1b[0K\n\x1b[0Ksection_start:1733400051:cleanup_file_variables[collapsed=true]\r\x1b[0KCleaning up\n';
  assert.equal(clean(raw), 'Executing "step_script" stage\n$ pnpm test\nFAIL x\n\nCleaning up\n');
  // not a marker: no 9+ digit time, or no \r after it
  assert.equal(clean('section_start:12:x\r'), 'section_start:12:x');
});

test('tailLines and headLines', () => {
  assert.deepEqual(tailLines('a\nb\nc\n', 2), ['b', 'c']);
  assert.deepEqual(tailLines(['a', 'b'], 5), ['a', 'b']);
  assert.deepEqual(tailLines('a\n', 0), []);
  assert.deepEqual(headLines(['a', 'b', 'c', 'd'], 3), ['a', 'b', '… 2 more lines']);
  assert.deepEqual(headLines(['a', 'b'], 3), ['a', 'b']);
  assert.deepEqual(headLines(['a', 'b', 'c'], 2, (k) => `+${k}`), ['a', '+2']);
});
