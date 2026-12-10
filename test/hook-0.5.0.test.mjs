// 0.5.0: an executor left unwrapped for want of an allow rule is said once per
// session, so a skip no longer looks like a hook that is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { decide, suggestRule } from '../src/hook.mjs';

const memory = () => {
  const ids = new Set();
  return { seen: (id) => ids.has(id), mark: (id) => ids.add(id) };
};
const ev = (command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command }, session_id: 's1', ...extra });
const none = { allow: [], ask: [], deny: [] };

test('no allow rule: the skip says which rule to add, once per session', () => {
  const hint = memory();
  const first = decide(ev('npm test'), { rules: none, hint });
  assert.match(first.systemMessage, /`npm test` was not wrapped/);
  assert.match(first.systemMessage, /Bash\(npm test:\*\)/);
  assert.equal(first.hookSpecificOutput, undefined);
  assert.equal(decide(ev('npm run build'), { rules: none, hint }), null);
  assert.match(decide(ev('npm test', { session_id: 's2' }), { rules: none, hint }).systemMessage, /not wrapped/);
});

test('no hint without a hint store, a session id, or a skip caused by a missing rule', () => {
  assert.equal(decide(ev('npm test'), { rules: none }), null);
  assert.equal(decide(ev('npm test', { session_id: undefined }), { rules: none, hint: memory() }), null);
  assert.equal(decide(ev('cat README.md'), { rules: none, hint: memory() }), null);
  assert.equal(decide(ev('npm test', { permission_mode: 'plan' }), { rules: none, hint: memory() }), null);
  // the user's own ask or deny rule is a choice, not a mistake
  assert.equal(decide(ev('npm test'), { rules: { allow: [], ask: ['Bash(npm test:*)'], deny: [] }, hint: memory() }), null);
});

test('an allowed command is wrapped and uses no hint', () => {
  const hint = memory();
  const out = decide(ev('npm test'), { rules: { allow: ['Bash(npm test:*)'], ask: [], deny: [] }, hint });
  assert.equal(out.hookSpecificOutput.permissionDecision, 'allow');
  assert.equal(out.systemMessage, undefined);
  assert.equal(hint.seen('s1'), false);
});

test('a stage that is not the wrapped executor gets no rule suggestion', () => {
  const allowTest = { allow: ['Bash(npm test:*)'], ask: [], deny: [] };
  for (const command of ['npm test && git log -1', 'npm test && rm -rf build', 'npm test && curl -s http://x']) {
    const out = decide(ev(command), { rules: allowTest, hint: memory() });
    assert.match(out.systemMessage, /the command was not wrapped/);
    assert.doesNotMatch(out.systemMessage, /Add Bash\(/);
  }
  assert.match(decide(ev('npm test && rm -rf build'), { rules: allowTest, hint: memory() }).systemMessage, /`rm`/);
});

test('an executor is named before another unallowed stage', () => {
  const out = decide(ev('git log -1 && npm test'), { rules: none, hint: memory() });
  assert.match(out.systemMessage, /`npm test` was not wrapped/);
  assert.match(out.systemMessage, /Bash\(npm test:\*\)/);
});

test('no rule is suggested when it would not match the command as written', () => {
  for (const command of ['timeout 60 npm test', 'env CI=1 pnpm test', 'X=1 npm test', 'git -C /repo commit -m x', 'pnpm --filter api test']) {
    const out = decide(ev(command), { rules: none, hint: memory() });
    assert.ok(out, command);
    assert.doesNotMatch(out.systemMessage, /Add Bash\(/, command);
    assert.match(out.systemMessage, /matches the command as written/, command);
  }
  assert.equal(suggestRule('timeout 60 npm test'), null);
});

test('the message shows the program, not the arguments or env values', () => {
  const out = decide(ev('DATABASE_URL=postgres://u:secretpw@h/db npm test -- --grep "x\u001b[31my"'), { rules: none, hint: memory() });
  assert.doesNotMatch(out.systemMessage, /secretpw|\u001b/);
});

test('flags and their values never reach the message', () => {
  const out = decide(ev('node --test --test-name-pattern="S3|F7" --token=abc123 t.mjs'), { rules: none, hint: memory() });
  assert.match(out.systemMessage, /`node` was not wrapped/);
  assert.doesNotMatch(out.systemMessage, /S3|abc123|--token|--test-name/);
  assert.match(decide(ev('pnpm run build:libs --secret x'), { rules: none, hint: memory() }).systemMessage, /`pnpm run build:libs` was not wrapped/);
});

test('a hint store that cannot record the session says nothing', () => {
  const hint = { seen: () => false, mark: () => false };
  assert.equal(decide(ev('npm test'), { rules: none, hint }), null);
});

test('suggestRule', () => {
  assert.equal(suggestRule('npm test'), 'Bash(npm test:*)');
  assert.equal(suggestRule('pnpm run build:libs'), 'Bash(pnpm run build:libs:*)');
  assert.equal(suggestRule('npx tsc --noEmit'), 'Bash(npx tsc:*)');
  assert.equal(suggestRule('make'), 'Bash(make:*)');
  assert.equal(suggestRule('python -m pytest -q'), 'Bash(python -m pytest:*)');
  assert.equal(suggestRule('node --test x.mjs'), 'Bash(node --test:*)');
  assert.equal(suggestRule('jest --ci'), 'Bash(jest:*)');
});

test('bin/hook.mjs prints the message once per session and nothing else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-hint-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-home-'));
  const hook = new URL('../bin/hook.mjs', import.meta.url).pathname;
  const call = (sid) =>
    spawnSync('node', [hook], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test' }, session_id: sid, cwd: dir }),
      env: { ...process.env, HOME: home, RUN_TOOL_LOG_DIR: path.join(dir, 'logs'), CLAUDE_PROJECT_DIR: dir },
      encoding: 'utf8',
    });
  const a = call('abc');
  assert.equal(a.status, 0);
  assert.match(JSON.parse(a.stdout).systemMessage, /Bash\(npm test:\*\)/);
  assert.equal(call('abc').stdout, '');
  assert.match(JSON.parse(call('def').stdout).systemMessage, /not wrapped/);
});

const binCall = (sid, { logDir, home }) =>
  spawnSync('node', [new URL('../bin/hook.mjs', import.meta.url).pathname], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test' }, session_id: sid, cwd: home }),
    env: { ...process.env, HOME: home, RUN_TOOL_LOG_DIR: logDir, CLAUDE_PROJECT_DIR: home },
    encoding: 'utf8',
  });

test('bin/hook.mjs: two sessions alternating get the hint once each', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-alt-'));
  const o = { logDir: path.join(home, 'logs'), home };
  const out = ['A', 'B', 'A', 'B', 'A'].map((id) => binCall(id, o).stdout !== '');
  assert.deepEqual(out, [true, true, false, false, false]);
});

test('bin/hook.mjs: the session file stays bounded', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cap-'));
  const o = { logDir: path.join(home, 'logs'), home };
  for (let i = 0; i < 25; i++) binCall(`s${i}`, o);
  assert.equal(fs.readFileSync(path.join(o.logDir, '.hint-session'), 'utf8').split('\n').length, 20);
});

test('bin/hook.mjs: an unwritable log dir means no hint, and exit 0', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-ro-'));
  const file = path.join(home, 'not-a-dir');
  fs.writeFileSync(file, 'x');
  for (const id of ['a', 'a', 'a']) {
    const r = binCall(id, { logDir: file, home });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});

