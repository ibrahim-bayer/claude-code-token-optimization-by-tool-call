// Review of 0.3.0: rewrites that broke the command, rule forms, the Bash
// timeout, early-exit filters, filter file operands, and commands whose
// output is the record the agent asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { decide, plan, classifySegment, isSafeFilter, readsToEnd, bashTimeoutMs } from '../src/hook.mjs';

const RUN = '/opt/run-tool/bin/run.mjs';
const ev = (command, extra = {}, pmode = 'default') => ({ tool_name: 'Bash', tool_input: { command, ...extra }, permission_mode: pmode, cwd: '/x' });
const ALLOW_ALL = { allow: ['Bash'], ask: [], deny: [] };
const rewrite = (c, rules = ALLOW_ALL, env = {}) => decide(ev(c), { runPath: RUN, rules, env })?.hookSpecificOutput?.updatedInput?.command ?? null;
const bashOk = (c) => spawnSync('bash', ['-n', '-c', c]).status === 0;

test('a blank line or a line break after an operator keeps the rewrite valid bash', () => {
  for (const c of ['npm test\n\nnpm run build', 'npm test &&\nnpm run build', 'npm test ||\n  npm run build', 'npm test;\nnpm run build', '\nnpm test\n', 'npm test 2>&1 |\n  tail -5']) {
    const out = rewrite(c);
    assert.ok(out, JSON.stringify(c));
    assert.ok(bashOk(out), `${JSON.stringify(c)} -> ${out}`);
  }
  // the operator before the line break survives: `a &&\n b` stays `a && b`
  assert.match(rewrite('npm test &&\nnpm run build'), /'npm test' && node /);
  assert.deepEqual(plan('npm test &&\n\nnpm run build').map((p) => p.op), ['&&', '']);
});

test('ask and deny rules also match the stage without extra spaces, env assignments or wrappers', () => {
  const rules = { allow: ['Bash(git:*)', 'Bash(npm:*)', 'Bash(timeout:*)', 'Bash(GIT_TRACE=0 git:*)'], ask: [], deny: ['Bash(git push:*)', 'Bash(npm publish:*)'] };
  for (const pmode of ['default', 'bypassPermissions']) {
    for (const c of ['git  push origin main', 'GIT_TRACE=0 git push origin main', 'timeout 60 npm publish', 'env FOO=1 npm publish', 'nice git push', 'git push 2>&1 | tail -3'])
      assert.equal(decide(ev(c, {}, pmode), { runPath: RUN, rules, env: {} }), null, `${pmode}: ${c}`);
  }
  assert.equal(decide(ev('npm publish'), { runPath: RUN, rules: { ...ALLOW_ALL, deny: ['Bash(npm publish)'] }, env: { RUN_TOOL_HOOK: 'always' } }), null);
  // a rule that matches nothing still lets the command wrap
  assert.ok(decide(ev('git  commit -m x'), { runPath: RUN, rules, env: {} }));
});

test('the run timeout follows BASH_DEFAULT_TIMEOUT_MS and BASH_MAX_TIMEOUT_MS', () => {
  assert.equal(bashTimeoutMs(undefined, {}), 120000);
  assert.equal(bashTimeoutMs(undefined, { BASH_DEFAULT_TIMEOUT_MS: '600000' }), 600000);
  assert.equal(bashTimeoutMs(900000, {}), 600000);
  assert.equal(bashTimeoutMs(900000, { BASH_MAX_TIMEOUT_MS: '1200000' }), 900000);
  assert.equal(bashTimeoutMs(30000, { BASH_DEFAULT_TIMEOUT_MS: '600000' }), 30000);
  assert.equal(bashTimeoutMs(undefined, { BASH_DEFAULT_TIMEOUT_MS: 'x' }), 120000);
  assert.match(rewrite('npm test', ALLOW_ALL, { BASH_DEFAULT_TIMEOUT_MS: '600000' }), /--timeout 595 /);
});

test('a filter that can stop reading early keeps the pipeline unwrapped (pipefail would report SIGPIPE)', () => {
  for (const s of ['head -5', 'head', 'grep -q ok', 'grep -m 1 FAIL', 'grep -lr x', 'grep --quiet x', 'rg -m1 x', "sed 5q", "sed -n '1,5p;5q'", "awk '/FAIL/{print; exit}'"])
    assert.equal(readsToEnd(s), false, s);
  for (const s of ['tail -40', 'grep -n FAIL', 'grep -v x 2>&1', 'wc -l', 'sort', "sed -n '1,20p'", "awk '{print $1}'", 'uniq -c'])
    assert.equal(readsToEnd(s), true, s);
  assert.equal(rewrite('npm test 2>&1 | head -50'), null);
  assert.equal(rewrite('npm test | grep -q passed'), null);
  assert.ok(rewrite('npm test 2>&1 | tail -50'));
  // pipefail with an early-exit filter really does fail
  assert.equal(spawnSync('bash', ['-o', 'pipefail', '-c', 'seq 1 1000000 | head -1']).status, 141);
});

test('a safe filter with a file operand needs its own allow rule', () => {
  for (const s of ['tail -n 5 /etc/passwd', 'tail /etc/passwd', 'grep -f /home/x/.ssh/id_rsa', 'grep x /etc/hosts', 'grep -r x', 'grep -e a b.txt', 'wc -l a.txt', 'wc --files0-from=list', 'cut -d: -f1 /etc/passwd', 'sort a.txt', 'sort -o out', 'sort -T /tmp', 'uniq in out', 'column a.txt', 'nl a.txt', 'head -- a'])
    assert.equal(isSafeFilter(s), false, s);
  for (const s of ['tail -n 5', 'tail -20', 'tail -n +3', 'grep -n FAIL', 'grep -e FAIL -e ERR', 'grep -iE "a|b"', "grep -v 'x y'", 'wc -l', 'cut -d: -f1', "tr -d '\\r'", 'tr a-z A-Z', 'sort -rn -k 2', 'uniq -c', 'uniq -f 2', 'column -t -s ,', 'nl -ba', 'tail -5 -', 'grep x 2>&1'])
    assert.equal(isSafeFilter(s), true, s);
  const rules = { allow: ['Bash(npm:*)'], ask: [], deny: [] };
  assert.equal(rewrite('npm test | tail -n 5 /etc/passwd', rules), null);
  assert.equal(rewrite('npm test | grep -f /home/x/.ssh/id_rsa', rules), null);
  assert.ok(rewrite('npm test | grep -n FAIL', rules));
});

test('help, version, JSON and log output is the record asked for: never wrapped', () => {
  for (const c of ['npm test -- --help', 'cargo build -h', 'pytest --version', 'make help', 'go help test', 'jest --json', 'eslint . --format json', 'eslint -f json .', 'vitest run --reporter=json', 'cargo build --message-format=json', 'pnpm audit --json', 'pnpm logs', 'pnpm --filter api logs', 'npm run logs', 'pnpm dev:logs', 'make log', 'docker compose logs api', 'git log -5', 'git status', 'git diff', 'rg TODO', 'ls -la', 'find . -name x'])
    assert.notEqual(classifySegment(c), 'exec', c);
  for (const c of ['npm test', 'pnpm install', 'eslint .', 'cargo build', 'pytest -q', 'make', 'git commit -m "fix json output"', 'npm test -- -t log', 'docker build -f Dockerfile .'])
    assert.equal(classifySegment(c), 'exec', c);
  // listing forms of git write commands
  for (const c of ['git stash list', 'git stash show -p', 'git worktree list', 'git tag', 'git tag -l', 'git tag --list "v1*"', 'git tag --sort=-v:refname', 'git submodule status', 'git -C /r worktree list'])
    assert.equal(classifySegment(c), 'read', c);
  for (const c of ['git stash', 'git stash pop', 'git tag v1.0', 'git tag -a v1 -m "release"', 'git tag -d v1', 'git worktree add x', 'git submodule update --init'])
    assert.equal(classifySegment(c), 'exec', c);
  // a record-asking executor next to a real one: only the real one wraps
  assert.deepEqual(plan('npm test && npm run logs').map((p) => p.wrap), [true, false]);
  // RUN_TOOL_HOOK_EXTRA does not override a request for records
  assert.equal(classifySegment('./scripts/ci.sh --help', /^\.\/scripts\/ci\.sh/), 'read');
});

test('only pass/fail work is exec: data scripts, servers and watch modes are left alone', () => {
  const exec = ['npx tsc --noEmit', 'npx -y prettier --check .', 'pnpm exec jest', 'npm run build', 'npm test', 'pnpm typecheck', 'pnpm check-types', 'pnpm build:libs', 'pnpm --filter web test:unit', 'yarn', 'yarn workspace web build', 'bun test', 'make', 'make -j4', 'make -C be test', 'timeout 60 make', 'go mod tidy', 'go test ./...', 'next build', 'vite build', 'vitest', 'prettier --write .', './gradlew build', './gradlew ktlintCheck', 'mvn clean install', 'nx affected -t test', 'nx run app:build', 'turbo run build', 'bazel test //...', 'uv run pytest -q', 'uv pip install x', 'poetry run pytest', 'bundle exec rspec', 'bundle install', 'flutter pub get', 'swift build'];
  const other = ['npx tsx scripts/list-users.ts', 'npx', 'pnpm exec tsx q.ts', 'pnpm db:dump', 'pnpm dev', 'npm start', 'npm run', 'yarn workspace web dev', 'bun run x.ts', 'make print-vars', 'go mod graph', 'go mod why x', 'npx prisma migrate status', 'npx prisma studio', 'next dev', 'next start', 'vite', 'nest start', 'webpack serve', 'tsc --watch', 'tsc -w', 'jest --watch', 'vitest list', 'jest --listTests', 'prettier src/a.ts', 'eslint --print-config a.ts', 'pytest --collect-only', './gradlew bootRun', './gradlew dependencies', 'mvn dependency:tree', 'nx graph', 'bazel query //x', 'uv run python x.py', 'uv pip list', 'bundle list', 'rake routes', 'flutter devices', 'playwright show-report', 'cypress open'];
  for (const c of exec) assert.equal(classifySegment(c), 'exec', c);
  for (const c of other) assert.notEqual(classifySegment(c), 'exec', c);
  // a migration was wrapped until 0.4.6: it changes state, so it runs as written
  for (const c of ['npx prisma migrate deploy', 'pnpm run db:migrate', 'rake db:migrate']) assert.equal(classifySegment(c), 'read', c);
  // a data script next to a build: only the build wraps
  assert.deepEqual(plan('pnpm build && pnpm db:dump').map((p) => p.wrap), [true, false]);
  // RUN_TOOL_HOOK_EXTRA still marks a data-looking script as exec
  assert.equal(classifySegment('pnpm seed', /^pnpm seed/), 'exec');
});
