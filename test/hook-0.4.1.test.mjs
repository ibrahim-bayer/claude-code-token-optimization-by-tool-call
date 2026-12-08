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

const PUSH = 'Enumerating objects: 5, done.\nCounting objects: 100% (5/5), done.\nDelta compression using up to 8 threads\nCompressing objects: 100% (3/3), done.\nWriting objects: 100% (3/3), 312 bytes | 312.00 KiB/s, done.\nTotal 3 (delta 2), reused 0 (delta 0), pack-reused 0\nremote: \nremote: To create a merge request for feat/x, visit:\nremote:   https://gitlab.example/g/p/-/merge_requests/new?x=1\nremote: \nTo gitlab.example:g/p.git\n * [new branch]      feat/x -> feat/x\n';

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

test('a tool called by path is the tool it names', () => {
  for (const c of ['node_modules/.bin/jest --ci', '../../node_modules/.bin/tsc --noEmit -p x', '/opt/app/node_modules/.bin/prettier --check src', './node_modules/.bin/eslint src', '/usr/bin/make test'])
    assert.equal(kind(c), 'exec', c);
  // data and server forms keep their rule, and an unknown script stays unwrapped
  for (const c of ['node_modules/.bin/prettier src/a.ts', 'node_modules/.bin/jest --watch', 'node_modules/.bin/tsc --showConfig', './scripts/ci.sh', './build/run-things test', '/usr/bin/make print-vars'])
    assert.notEqual(kind(c), 'exec', c);
  assert.equal(kind('./gradlew test'), 'exec');
});

test('a small success is shown as it is', () => {
  const o = { exitCode: 0, explainSuccess: true, logPath: '/home/u/.cache/run-tool/logs/20261206T100000-1-x.log' };
  assert.equal(extract('Checking formatting...\nAll matched files use Prettier code style!\n', o), 'Checking formatting...\nAll matched files use Prettier code style!');
  assert.equal(extract('ok\n', o), 'ok');
  // bigger output is still one line; the bare form (CLI, MCP) stays `0`
  assert.match(extract('x\n'.repeat(200), o), /^0 \(exit 0; 200 lines of output hidden by run-tool; log=/);
  assert.equal(extract('ok\n', { exitCode: 0 }), '0');
  assert.equal(extract('', o), '0 (exit 0, no output)');
  // a push keeps its remote: lines whether or not the output is small
  assert.match(extract('remote: https://x/mr/1\n'.repeat(1) + 'a\n'.repeat(200), { ...o, command: 'git push' }), /\nremote: https:\/\/x\/mr\/1$/);
});

import { slug } from '../src/exec.mjs';
test('log names carry the first 24 characters of the command', () => {
  assert.equal(slug('node_modules/.bin/jest --ci libs/common'), 'node-modules-bin-jest');
});

test('a failing jest run does not bring its passing tests back as context', () => {
  const pass = Array.from({ length: 30 }, (_, i) => `    ✓ ok ${i + 1} (1 ms)`).join('\n');
  const text = `FAIL jfail/a.test.js\n  cart\n${pass}\n    ✕ applies discount (6 ms)\n\n  ● cart › applies discount\n\n    expect(received).toEqual(expected) // deep equality\n\n    - Expected  - 1\n    + Received  + 1\n\n      at Object.toEqual (a.test.js:3:74)\n\n${'\n'.repeat(1)}Test Suites: 1 failed, 1 total\nTests:       1 failed, 30 passed, 31 total\nSnapshots:   0 total\nTime:        0.27 s\nRan all test suites.\n${'x\n'.repeat(40)}`;
  const out = extract(text, { exitCode: 1, command: 'jest', logPath: '/l.log' });
  assert.match(out, /profile=jest-vitest/);
  assert.match(out, /● cart › applies discount/);
  assert.doesNotMatch(out, /✓ ok 1[^0-9]/);
  assert.ok(out.length < text.length * 0.6, `${out.length} vs ${text.length}`);
});
