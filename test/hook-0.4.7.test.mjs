// 0.4.7: `node --test` with the TAP reporter puts `# ` before what a test file
// writes to stderr, so its warnings were not counted. The output is from a real
// run.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { signals, signalText } from '../src/signals.mjs';

const counts = (lines) => signalText(signals(lines.join('\n')));

const tap = [
  'TAP version 13',
  '# (node:1) [MONGOOSE] Warning: Duplicate schema index',
  '# (node:3757957) DeprecationWarning: old api',
  '# (Use `node --trace-deprecation ...` to show where the warning was created)',
  '# (node:3757957) Warning: plain one',
  '# Subtest: warns when the token expires',
  'ok 1 - warns when the token expires',
  '1..1',
  '# tests 1',
  '# pass 1',
  '# fail 0',
  '# skipped 0',
  '# todo 0',
];

test('warnings in TAP diagnostics are counted', () => {
  assert.equal(counts(tap), '1 passed, 3 warnings');
  assert.equal(counts(tap.map((l) => `libs/a test: ${l}`)), '1 passed, 3 warnings');
});

test('without a TAP summary, a `#` line is a comment, not a warning', () => {
  assert.equal(counts(['# warning: generated file, do not edit', 'key: value']), '');
});
