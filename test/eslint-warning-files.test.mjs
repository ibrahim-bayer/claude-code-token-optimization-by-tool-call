import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extract, bodyOf } from '../src/extract.mjs';

const pad = (s) => s + ' '.repeat(120);

test('eslint: 120 warning-only files do not crowd the output; errors, their file and the summary stay', () => {
  const lines = [''];
  for (let f = 0; f < 120; f++) {
    lines.push(`/repo/src/module-${f}/service-${f}.ts`);
    lines.push(pad(`  ${10 + f}:7  warning  This catch only logs the error and then swallows it`) + 'local/no-swallow');
    lines.push('');
  }
  lines.push('/repo/src/broken.ts');
  lines.push(pad("  4:7   error    'unused' is assigned a value but never used") + '@typescript-eslint/no-unused-vars');
  lines.push(pad('  5:18  error    Unexpected any. Specify a different type') + '@typescript-eslint/no-explicit-any');
  lines.push('');
  lines.push('✖ 122 problems (2 errors, 120 warnings)');
  const out = extract(lines.join('\n'), { exitCode: 1, logPath: '/tmp/l.log' });
  const body = bodyOf(out);
  assert.match(out, /profile=eslint/);
  assert.match(body, /\/repo\/src\/broken\.ts/);
  assert.match(body, /'unused' is assigned a value but never used {2}@typescript-eslint\/no-unused-vars/);
  assert.match(body, /Unexpected any/);
  assert.match(body, /✖ 122 problems/);
  assert.doesNotMatch(body, /module-3\//, 'warning-only file headers come back through the fill');
  assert.doesNotMatch(body, / {3,}@typescript/, 'lint rows keep their column padding');
  assert.ok(body.length < 1500, `body is ${body.length} chars`);
});

test('code frames keep their spacing so the caret still points at the column', () => {
  const lines = [...Array.from({ length: 70 }, (_, i) => `noise ${i}`),
    "src/a.ts:3:9 - error TS2322: Type 'string' is not assignable to type 'number'.", '',
    "3   const label: number = 'total';", '          ~~~~~', '', 'Found 1 error(s).'];
  const body = bodyOf(extract(lines.join('\n'), { exitCode: 1 }));
  assert.match(body, /\n {10}~~~~~\n/);
});
