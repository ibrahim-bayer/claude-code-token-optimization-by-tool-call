import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractWarnings, groupWarnings, isWarning, normalizeWarning } from '../src/warnings.mjs';
import { extract } from '../src/extract.mjs';

test('detects warn/warning/WARN/deprecat/⚠ case-insensitively', () => {
  for (const l of ['warning: unused variable', 'WARN  deprecated subdependency', '[warn] src/a.ts', 'DeprecationWarning: Buffer() is deprecated', '⚠ Compiled with issues', 'npm warn config production']) {
    assert.ok(isWarning(l), l);
  }
  for (const l of ['all good', 'Error: boom', 'forwarding request']) assert.ok(!isWarning(l), l);
});

test('excludes "0 warnings" summaries and echoed --warning flags', () => {
  assert.ok(!isWarning('✓ 0 errors, 0 warnings'));
  assert.ok(!isWarning('Compiled with no warnings'));
  assert.ok(!isWarning('$ eslint --max-warnings=0 src'));
  assert.ok(!isWarning('running cc --warnings-as-errors main.c'));
  assert.ok(isWarning('cc --warnings-as-errors main.c: warning: implicit declaration'));
});

test('normalises digits, hex runs and line:col pairs', () => {
  assert.equal(normalizeWarning('src/a.ts:12:5 warning unused x1'), 'src/a.ts:N:N warning unused xN');
  assert.equal(normalizeWarning('warn: object 3fa9c2d1e0 leaked'), 'warn: object H leaked');
  assert.equal(normalizeWarning('  warning at 10:20:30 '), 'warning at N:N');
});

test('groups by normalised form with counts and line refs', () => {
  const lines = [
    'build start',
    'src/a.ts:3:1 warning Unexpected any',
    'src/a.ts:9:4 warning Unexpected any',
    'ok',
    'DeprecationWarning: punycode is deprecated',
    'src/a.ts:40:2 warning Unexpected any',
    'src/a.ts:77:2 warning Unexpected any',
  ];
  const { total, groups } = groupWarnings(lines);
  assert.equal(total, 5);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].lines, [2, 3, 6, 7]);
  const out = extractWarnings(lines.join('\n'), { logPath: '/l.log' });
  assert.equal(
    out,
    ['warnings: 5 (2 unique) log=/l.log', '4× L2,L3,L6,…: src/a.ts:N:N warning Unexpected any', 'L5: DeprecationWarning: punycode is deprecated'].join('\n'),
  );
});

test('success output: 0 and the warning count without showWarning, 0 + section with it', () => {
  const text = 'compiling\nwarning: field `x` is never read\ndone\n';
  assert.equal(extract(text, { exitCode: 0 }), '0 (1 warning)');
  assert.equal(extract('all clean\n', { exitCode: 0, showWarning: true, logPath: '/l.log' }), '0');
  assert.equal(extract(text, { exitCode: 0, showWarning: true, logPath: '/l.log' }), '0\nwarnings: 1 (1 unique) log=/l.log\nL2: warning: field `x` is never read');
});

test('warnings section is capped at the budget with a "more" line', () => {
  const lines = Array.from({ length: 300 }, (_, i) => `warning: unique problem kind ${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvwxyz'[Math.floor(i / 100)]} here`);
  const out = extractWarnings(lines.join('\n'), { budgetChars: 1000, logPath: '/l.log' });
  assert.ok(out.length <= 1000, String(out.length));
  assert.match(out.split('\n').pop(), /^… \+\d+ more unique warnings$/);
  assert.match(out.split('\n')[0], /^warnings: 300 \(300 unique\) log=\/l\.log$/);
});
