// 0.4.1: output that is the answer stays visible (git push links, -json,
// docker build -q, git stash create), and watch scripts or flags are not wrapped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySegment, isWatchFlag, isWatchName } from '../src/hook.mjs';
import { extract, remoteLines } from '../src/extract.mjs';

const kind = (c) => classifySegment(c);

test('single-dash -json, docker build -q and git stash create print the answer', () => {
  for (const c of ['go test -json ./...', 'go vet -json ./...', 'docker build -q .', 'docker build --quiet -t x .', 'docker buildx build -q .', 'git stash create']) assert.equal(kind(c), 'read', c);
  for (const c of ['go test ./...', 'docker build .', 'docker build -t x .', 'docker buildx build .', 'git stash', 'git stash push -m x', 'git stash pop']) assert.equal(kind(c), 'exec', c);
});

test('a watch script or target is not an executor', () => {
  for (const c of ['npm run test:watch', 'pnpm test:watch', 'pnpm run watch-tests', 'yarn test:watchAll', 'npm run build:serve', 'make test-watch', 'nx run app:serve'])
    assert.notEqual(kind(c), 'exec', c);
  for (const c of ['npm run test:unit', 'pnpm test', 'npm run build', 'make test']) assert.equal(kind(c), 'exec', c);
  assert.ok(isWatchName('test:watch') && isWatchName('testWatchAll') && !isWatchName('test:unit'));
});

test('--watch is a watch flag, --watch=false is not', () => {
  for (const x of ['--watch', '--watchAll', '--watch=true', '--watchAll=1']) assert.ok(isWatchFlag(x), x);
  for (const x of ['--watch=false', '--watchAll=false', '--watch=0', '--watches', '--no-watch']) assert.ok(!isWatchFlag(x), x);
  assert.notEqual(kind('npm test -- --watch'), 'exec');
  assert.notEqual(kind('jest --watch'), 'exec');
  assert.equal(kind('jest --watchAll=false'), 'exec');
  assert.equal(kind('vitest run --watch=false'), 'exec');
});

const PUSH = 'Enumerating objects: 5, done.\nremote: \nremote: To create a merge request for feat/x, visit:\nremote:   https://gitlab.example/g/p/-/merge_requests/new?x=1\nremote: \nTo gitlab.example:g/p.git\n * [new branch]      feat/x -> feat/x\n';

test('a successful git push keeps the server\'s remote: lines', () => {
  const out = extract(PUSH, { exitCode: 0, command: 'git push -u origin feat/x', explainSuccess: true, logPath: '/l.log' });
  const lines = out.split('\n');
  assert.match(lines[0], /^0 \(exit 0; \d+ lines of output hidden by run-tool; log=\/l\.log\)$/);
  assert.deepEqual(lines.slice(1), ['remote: To create a merge request for feat/x, visit:', 'remote: https://gitlab.example/g/p/-/merge_requests/new?x=1']);
  assert.equal(extract(PUSH, { exitCode: 0, command: 'git push origin x 2>&1 | tail -20' }).split('\n').length, 3);
  // other commands, and pushes with no remote: lines, stay one line
  assert.equal(extract(PUSH, { exitCode: 0, command: 'npm test' }), '0');
  assert.equal(extract('Everything up-to-date\n', { exitCode: 0, command: 'git push' }), '0');
  assert.equal(remoteLines('', 'git push'), '');
});

test('remote: lines are capped and deduplicated', () => {
  const many = Array.from({ length: 30 }, (_, i) => `remote: line ${i}`).join('\n') + '\nremote: line 0\n';
  assert.equal(remoteLines(many, 'git push').split('\n').length, 8);
  assert.equal(remoteLines('remote: a\nremote: a\n', 'git push'), 'remote: a');
});
