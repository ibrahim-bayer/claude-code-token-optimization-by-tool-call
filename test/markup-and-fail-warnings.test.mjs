import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extract, bodyOf } from '../src/extract.mjs';

const filler = (n, s) => Array.from({ length: n }, (_, i) => `${s} ${i}`);

test('a Testing Library DOM dump is folded so the failing assertion frame fits', () => {
  const dom = ['Ignored nodes: comments, script, style', '<body', '  style=""', '>'];
  for (let i = 0; i < 300; i++) dom.push(`${'  '.repeat(i % 6)}<div`, `${'  '.repeat(i % 6)}  class="flex gap-${i} items-center justify-between px-4 py-2 rounded-md"`, `${'  '.repeat(i % 6)}>`);
  const lines = [
    ...filler(30, 'setup line'),
    ' FAIL  src/a.test.tsx > shows the refusal',
    'TestingLibraryElementError: Unable to find an element by: [data-testid="refusal"]',
    ...dom,
    ' ❯ src/a.test.tsx:99:34',
    '     99|     const refusal = await screen.findByTestId(\'refusal\')',
    '    100|     expect(deleteCalls[0]).toContain(`/api/customers/segments/${ID}`)',
    '',
    ' Test Files  1 failed (1)',
    '      Tests  1 failed | 4 passed (5)',
  ];
  const out = extract(lines.join('\n'), { exitCode: 1, logPath: '/tmp/l.log' });
  assert.match(out, /lines of markup, L\d+-L\d+\)/);
  assert.match(out, /Unable to find an element/);
  assert.match(out, /\/api\/customers\/segments/);
  assert.match(out, /Tests {2}1 failed/);
  assert.ok(bodyOf(out).length <= 6000);
});

test('short markup runs are not folded', () => {
  const lines = [...filler(70, 'noise'), 'Error: boom', '<div', '  class="x"', '>', ...filler(5, 'end')];
  const out = extract(lines.join('\n'), { exitCode: 1, logPath: '/tmp/l.log' });
  assert.doesNotMatch(out, /lines of markup/);
});

test('showWarning on a failure appends warnings within the budget', () => {
  const lines = [...filler(80, 'compiling'), '  162:3  warning  Async method \'revertAllUnsafe\' has too many lines (87)  max-lines-per-function', '  170:1  error  Unexpected any  @typescript-eslint/no-explicit-any', '', '✖ 2 problems (1 error, 1 warning)'];
  const text = lines.join('\n');
  const without = extract(text, { exitCode: 1, logPath: '/tmp/l.log' });
  const withW = extract(text, { exitCode: 1, logPath: '/tmp/l.log', showWarning: true });
  assert.match(withW, /revertAllUnsafe/);
  assert.match(withW, /Unexpected any/);
  assert.ok(bodyOf(withW).length <= 6000);
  assert.match(without, /Unexpected any/);
});
