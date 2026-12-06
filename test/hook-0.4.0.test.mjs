// 0.4.0: the per-call opt-out (RUN_TOOL_RAW, --raw, raw) and interactive or
// run-until-stopped commands, which are never wrapped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, classifySegment, hasRawMarker, isInteractive, programOf } from '../src/hook.mjs';

const RUN = '/opt/run-tool/bin/run.mjs';
const ev = (command) => ({ tool_name: 'Bash', tool_input: { command }, permission_mode: 'default', cwd: '/x' });
const rewrite = (c) => decide(ev(c), { runPath: RUN, rules: { allow: ['Bash'], ask: [], deny: [] }, env: {} })?.hookSpecificOutput?.updatedInput?.command ?? null;

test('RUN_TOOL_RAW=1 leaves the whole command alone', () => {
  assert.ok(rewrite('pnpm test'));
  for (const c of ['RUN_TOOL_RAW=1 pnpm test', 'env RUN_TOOL_RAW=1 pnpm test', 'FOO=1 RUN_TOOL_RAW=true pnpm test', 'cd app && RUN_TOOL_RAW=1 pnpm test 2>&1 | tail -5', 'pnpm build && RUN_TOOL_RAW=yes pnpm test'])
    assert.equal(rewrite(c), null, c);
  // only a leading assignment counts, and only a true value
  for (const c of ['pnpm test RUN_TOOL_RAW=1', 'RUN_TOOL_RAW=0 pnpm test', 'echo RUN_TOOL_RAW=1; pnpm test']) assert.ok(rewrite(c), c);
  assert.ok(hasRawMarker('RUN_TOOL_RAW=1 x'));
  assert.ok(!hasRawMarker('x RUN_TOOL_RAW=1'));
});

test('interactive and run-until-stopped forms are not executors', () => {
  const left = [
    'git rebase -i HEAD~3', 'git add -p', 'git add -i', 'git checkout -p', 'git stash --patch', 'git commit -p',
    'playwright test --ui', 'npx playwright test --debug', 'vitest --ui', 'pytest --pdb', 'node --inspect-brk app.js',
    'gradle build --continuous', './gradlew test -t', 'pnpm update -i', 'pnpm up --interactive',
    'docker compose up', 'docker compose up web', 'docker compose -f x.yml up --build',
  ];
  for (const c of left) assert.notEqual(classifySegment(c), 'exec', c);
  const wrapped = ['git rebase main', 'git fetch -p', 'git commit -m x', 'git commit -i file -m x', 'playwright test', 'pytest -x', 'gradle build', 'pnpm update', 'docker compose up -d', 'docker compose up --abort-on-container-exit', 'docker compose up --wait'];
  for (const c of wrapped) assert.equal(classifySegment(c), 'exec', c);
  assert.ok(isInteractive(programOf('git rebase -i HEAD~3')));
});

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'run.mjs');
const cli = (args, logDir) => spawnSync(process.execPath, [bin, ...args], { env: { ...process.env, RUN_TOOL_LOG_DIR: logDir }, encoding: 'utf8' });

test('cli --raw prints the whole output, writes the log and keeps the exit code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-raw-'));
  let r = cli(['--raw', '--', 'echo one; echo two'], dir);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'one\ntwo\n');
  r = cli(['--raw', '--', 'echo out; exit 3'], dir);
  assert.equal(r.status, 3);
  assert.equal(r.stdout, 'out\n');
  const log = fs.readFileSync(cli(['--last'], dir).stdout.trim(), 'utf8');
  assert.match(log, /^out/);
  // without --raw the same success is one line
  assert.equal(cli(['--', 'echo one; echo two'], dir).stdout, '0\n');
});

test('mcp raw returns the whole output', async () => {
  const mcp = path.join(path.dirname(bin), 'mcp.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-raw-mcp-'));
  const req = (id, args) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'run', arguments: args } });
  const r = spawnSync(process.execPath, [mcp], {
    input: [req(1, { command: 'echo a; echo b', raw: true }), req(2, { command: 'echo a; echo b' })].join('\n') + '\n',
    env: { ...process.env, RUN_TOOL_LOG_DIR: dir },
    encoding: 'utf8',
  });
  const out = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(out.find((m) => m.id === 1).result.content[0].text, 'a\nb');
  assert.equal(out.find((m) => m.id === 2).result.content[0].text, '0');
});
