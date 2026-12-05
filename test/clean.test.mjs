import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clean, stripAnsi, resolveCR, cutLine } from '../src/clean.mjs';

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
