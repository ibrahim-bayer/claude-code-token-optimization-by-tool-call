import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extract } from '../src/extract.mjs';

const run = (text) => extract(text, { exitCode: 1, command: 'npm run e2e', logPath: '/tmp/x.log' });

const failure = (project) => [
  `  1) ${project}e2e/total.spec.ts:10:1 › cart total is shown ──────────`,
  '',
  '    Error: expect(received).toBe(expected)',
  '',
  '    Expected: 42',
  '    Received: 41',
  '',
  '        at /work/widget-shop/e2e/total.spec.ts:12:32',
  '',
  '  1 failed',
  `    ${project}e2e/total.spec.ts:10:1 › cart total is shown ──────────`,
  '  200 passed (4.1s)',
];

// the line reporter prints no ✘ row, so the failure block is the only signature
for (const [name, project] of [['no project name', ''], ['a project name with a space', '[Mobile Safari] › ']]) {
  test(`playwright line reporter with ${name}`, () => {
    const rows = Array.from({ length: 200 }, (_, i) => `[${i + 1}/201] ${project}e2e/list.spec.ts:4:3 › item ${i} loads`);
    const out = run(['Running 201 tests using 1 worker', '', ...rows, ...failure(project)].join('\n'));
    assert.match(out, /profile=playwright/);
    for (const s of ['Expected: 42', 'Received: 41', 'total.spec.ts:12:32', '1 failed', '200 passed']) assert.ok(out.includes(s), s);
  });
}
