import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { extractWarnings, groupWarnings } from '../src/warnings.mjs';
import { hookDecision } from '../src/index.mjs';

const box = [
  'Packages: +2318',
  '╭ Warning ───────────────────────────────────────╮',
  '│                                                │',
  '│   Ignored build scripts: bcrypt, esbuild,      │',
  '│   prisma.                                      │',
  '│   Run "pnpm approve-builds" to pick.           │',
  '│                                                │',
  '╰────────────────────────────────────────────────╯',
  'Done in 20.2s',
];

test('a boxed warning shows what the box says, at the line of its top border', () => {
  const out = extractWarnings(box.join('\n'), { logPath: '/tmp/x.log' });
  assert.equal(out, 'warnings: 1 (1 unique) log=/tmp/x.log\nL2: Warning: Ignored build scripts: bcrypt, esbuild, prisma. Run "pnpm approve-builds" to pick.');
});

test('a warning word inside the box is not counted again', () => {
  const lines = ['┌ Warning ──┐', '│ left-pad is deprecated │', '└───────────┘'];
  assert.equal(groupWarnings(lines).total, 1);
});

test('a box that never closes leaves the lines after it alone', () => {
  const lines = ['╭ Warning ──╮', 'npm warn deprecated left-pad@1.0.0'];
  assert.equal(groupWarnings(lines).total, 2);
});

test('hookDecision without runPath wraps with the packaged run.mjs', () => {
  const event = { tool_name: 'Bash', tool_input: { command: 'npm test' }, permission_mode: 'bypassPermissions' };
  const out = hookDecision(event, { env: {}, rules: { allow: [], ask: [], deny: [] } });
  const runPath = /^node '([^']+)' /.exec(out.hookSpecificOutput.updatedInput.command)?.[1];
  assert.ok(runPath?.endsWith('/bin/run.mjs'), runPath);
  assert.ok(fs.existsSync(runPath), runPath);
});
