// 0.4.5: found by replaying 100 real Bash calls of an agent. A success hid
// output the agent had asked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, classifySegment } from '../src/hook.mjs';
import { extract, SMALL_SUCCESS_CHARS } from '../src/extract.mjs';

const ALLOW_ALL = { allow: ['Bash(*)'], ask: [], deny: [] };
const rewrite = (command) =>
  decide({ tool_name: 'Bash', tool_input: { command } }, { runPath: '/p/run.mjs', rules: ALLOW_ALL, env: {} })?.hookSpecificOutput.updatedInput.command ?? null;
const ok = (text, extra = {}) => extract(text, { exitCode: 0, explainSuccess: true, logPath: '/l/x.log', ...extra });
const lines = (n) => Array.from({ length: n }, (_, i) => `ok ${i + 1} - passes`).join('\n');

test('the hook marks a pipeline the agent filtered itself', () => {
  assert.match(rewrite('npm test 2>&1 | grep -E "^# (tests|fail)"'), / --explain-success --filtered --timeout /);
  assert.match(rewrite('npm test | tail -40'), / --filtered /);
  assert.doesNotMatch(rewrite('npm test 2>&1'), /--filtered/);
});

test('a filtered success is shown as it is, up to the budget', () => {
  const text = lines(40);
  assert.ok(text.length > SMALL_SUCCESS_CHARS);
  assert.equal(ok(text, { filtered: true }), text);
  assert.match(ok(lines(40), { filtered: true, budgetChars: 100 }), /^0 \(exit 0; 40 lines of output hidden/);
  // without --explain-success a success stays `0`
  assert.equal(extract(text, { exitCode: 0, filtered: true }), '0');
});

test('run takes --filtered', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-045-'));
  const bin = fileURLToPath(new URL('../bin/run.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [bin, '--explain-success', '--filtered', '--', 'seq 1 200'], { encoding: 'utf8', env: { ...process.env, RUN_TOOL_LOG_DIR: dir } });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim().split('\n').length, 200);
});

test('a small success keeps what only it says: the commit, the new HEAD', () => {
  const commit = '[detached HEAD 239594f518] fix(x): a subject line of ordinary length for a commit in a repository (#12)\n 2 files changed, 53 insertions(+), 5 deletions(-)';
  assert.equal(ok(commit), commit);
  assert.match(ok('x'.repeat(SMALL_SUCCESS_CHARS + 1)), /^0 \(exit 0; 1 line of output hidden/);
});

test('prettier --write names the files it wrote', () => {
  const out = ok(
    ['src/a/one.service.ts 80ms (unchanged)', 'src/a/two.service.ts 136ms', ...Array.from({ length: 8 }, (_, i) => `src/a/__tests__/same-${i}.spec.ts 30ms (unchanged)`)].join('\n'),
    { command: 'env -C /app npx prettier --write src' },
  );
  assert.deepEqual(out.split('\n').slice(1), ['prettier wrote 1 of 10 files:', 'src/a/two.service.ts']);

  const same = Array.from({ length: 12 }, (_, i) => `src/a/file-number-${i}.ts 30ms (unchanged)`).join('\n');
  assert.equal(ok(same, { command: 'prettier -w src' }).split('\n')[1], 'prettier wrote 0 of 12 files');

  const many = Array.from({ length: 25 }, (_, i) => `src/a/file-number-${i}.ts 30ms`).join('\n');
  const capped = ok(many, { command: 'prettier --write src' }).split('\n');
  assert.equal(capped.at(-1), '… +5 more (see log)');
  assert.equal(capped.length, 23);

  assert.equal(ok(many, { command: 'npm test' }).split('\n').length, 1);
});

test('options between `run` and the script name are not the script', () => {
  for (const c of ['pnpm run --silent build:libs', 'npm run -s lint', 'pnpm run --if-present test', 'pnpm run --filter web build', 'npm run -w web test']) {
    assert.equal(classifySegment(c), 'exec', c);
  }
  assert.equal(classifySegment('pnpm run --filter build dev'), 'other');
  assert.equal(classifySegment('npm run -s test:log'), 'other');
});

test('dry runs, patch statistics and coverage reports are the answer: not wrapped', () => {
  for (const c of [
    'git add -n .', 'git rm -rn dist', 'git mv -n a b', 'git push -n origin HEAD', 'git push --dry-run origin HEAD',
    'git commit --dry-run', 'git fetch --dry-run', 'git worktree prune -n -v', 'git apply --stat x.patch',
    'git apply --numstat x.patch', 'git apply --summary x.patch', 'npm publish --dry-run', 'npx jest --coverage src/a',
    'npx vitest run --coverage', 'pytest --cov=src', 'node --test --experimental-test-coverage',
    'npx tsc --noEmit --extendedDiagnostics', 'npx tsc --noEmit --diagnostics', 'npx tsc --traceResolution',
    'make -n build', 'ninja -n',
  ]) {
    assert.equal(rewrite(c), null, c);
  }
});

test('the same letters elsewhere still do work: wrapped', () => {
  for (const c of [
    'git commit -n -m x', 'git fetch -n origin', 'git merge -n topic', 'git cherry-pick -n abc123', 'git apply --check x.patch',
    'npx jest --coverage=false src/a', 'npx jest --no-coverage src/a', 'git push origin HEAD',
  ]) {
    assert.notEqual(rewrite(c), null, c);
  }
});
