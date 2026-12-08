import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { splitSegments, classifySegment, plan, decide, loadRules } from '../src/hook.mjs';

const RUN = '/opt/run-tool/bin/run.mjs';
const ev = (command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command, ...extra }, permission_mode: 'default', cwd: '/x' });
const ALLOW_ALL = { allow: ['Bash'], ask: [], deny: [] };

test('splitSegments: operators outside quotes only, fd redirects kept', () => {
  assert.deepEqual(
    splitSegments(`git commit -m "a; b && c" && git push 2>&1 | tail -3`).map((s) => [s.text, s.op]),
    [['git commit -m "a; b && c"', '&&'], ['git push 2>&1', '|'], ['tail -3', '']],
  );
  assert.equal(splitSegments('cat <<EOF\nx\nEOF'), null);
  assert.equal(splitSegments(`echo 'open`), null);
});

test('classifySegment: executors, reads and everything else', () => {
  for (const c of ['npm test', 'pnpm -C be install --offline', 'pnpm --filter web build', 'yarn', 'npx tsc --noEmit', 'jest src', 'pytest -q', 'python3 -m pytest', 'go test ./...', 'cargo build', 'git -C /r commit -m x', 'git push', 'docker build .', 'docker compose up -d', 'node --test test/', 'FOO=1 env -C /x npm run lint', 'timeout 60 make'])
    assert.equal(classifySegment(c), 'exec', c);
  for (const c of ['cat a', 'grep -rn x .', 'git diff', 'git log --oneline', 'npm ls', 'pnpm why react', 'pip list'])
    assert.notEqual(classifySegment(c), 'exec', c);
  assert.equal(classifySegment('curl -s http://x'), 'other');
  assert.equal(classifySegment('node scripts/print-json.js'), 'other');
  assert.equal(classifySegment('cd /a'), 'cd');
  assert.equal(classifySegment(`node '/opt/run-tool/bin/run.mjs' -- 'npm test'`), 'wrapped');
});

test('plan: each pipeline on its own; filters after an executor are fine', () => {
  const wraps = (c) => (plan(c) || []).map((p) => [p.text, p.wrap, p.op]);
  assert.deepEqual(wraps('npm test 2>&1 | tail -20'), [['npm test 2>&1 | tail -20', true, '']]);
  assert.deepEqual(wraps('npm test; npm run build'), [['npm test', true, ';'], ['npm run build', true, '']]);
  assert.deepEqual(wraps('ls -a && cat package.json && pnpm install 2>&1 | tail -5'), [
    ['ls -a', false, '&&'],
    ['cat package.json', false, '&&'],
    ['pnpm install 2>&1 | tail -5', true, ''],
  ]);
  assert.deepEqual(wraps('npm test |& grep FAIL'), [['npm test 2>&1 | grep FAIL', true, '']]);
  assert.equal(plan('npm run dev &'), null);
  assert.equal(plan('curl -s localhost:3000/api'), null);
  assert.equal(plan('cat a | npm test'), null);
  assert.equal(plan('npm test | xargs echo'), null);
  assert.equal(plan(`node '/opt/run-tool/bin/run.mjs' -- 'npm test'`), null);
});

test('decide: keeps cd and reads outside, maps the Bash timeout to run --timeout', () => {
  const out = decide(ev(`cd /app && npm test -- -t 'it works' 2>&1 | tail -40; git log -1`, { timeout: 60000, description: 'tests' }), { runPath: RUN, rules: ALLOW_ALL, env: {} });
  const u = out.hookSpecificOutput;
  assert.equal(u.permissionDecision, 'allow');
  assert.equal(u.updatedInput.description, 'tests');
  assert.equal(u.updatedInput.command, `cd /app && node '${RUN}' --explain-success --filtered --timeout 55 -- 'npm test -- -t '\\''it works'\\'' 2>&1 | tail -40' ; git log -1`);
  // the quoted body survives a real shell round trip
  const body = /-- ('.*') ; git/.exec(u.updatedInput.command)[1];
  const r = spawnSync('bash', ['-c', `printf %s ${body}`]);
  assert.equal(r.stdout.toString(), `npm test -- -t 'it works' 2>&1 | tail -40`);
  assert.match(decide(ev('npm test'), { runPath: RUN, rules: ALLOW_ALL, env: {} }).hookSpecificOutput.updatedInput.command, /--timeout 115 /);
});

test('decide: wraps only when the user rules allow the whole command', () => {
  const rules = { allow: ['Bash(npm test:*)', 'Bash(npm ci)', 'Bash(cat:*)'], ask: [], deny: ['Bash(git push:*)'] };
  const d = (c, r = rules) => decide(ev(c), { runPath: RUN, rules: r, env: {} });
  assert.ok(d('npm test'));
  assert.ok(d('npm test -- --watch=false 2>&1 | tail -30'));
  assert.ok(d('cd /app && npm ci && npm test'));
  assert.ok(d('cat a && npm test'));
  assert.equal(d('rm -rf build && npm test'), null);
  assert.equal(d('npm testx'), null);
  assert.equal(d('npm run build'), null);
  assert.equal(d('npm test && git push'), null);
  assert.equal(d('npm test | tail', { allow: ['Bash'], ask: [], deny: ['Bash(tail:*)'] }), null);
  assert.equal(d('npm test', { allow: [], ask: [], deny: [] }), null);
  assert.ok(decide(ev('npm run lint'), { runPath: RUN, rules: { allow: ['Bash(npm run *)'], ask: [], deny: [] }, env: {} }));
});

test('decide: modes and switches', () => {
  const none = { allow: [], ask: [], deny: [] };
  const bypass = decide({ ...ev('npm test'), permission_mode: 'bypassPermissions' }, { runPath: RUN, rules: none, env: {} });
  assert.ok(bypass);
  assert.equal(bypass.hookSpecificOutput.permissionDecision, undefined);
  const always = decide(ev('npm test'), { runPath: RUN, rules: none, env: { RUN_TOOL_HOOK: 'always' } });
  assert.equal(always.hookSpecificOutput.permissionDecision, undefined);
  assert.equal(decide({ ...ev('npm test'), permission_mode: 'plan' }, { runPath: RUN, rules: ALLOW_ALL, env: {} }), null);
  assert.equal(decide(ev('npm test'), { runPath: RUN, rules: ALLOW_ALL, env: { RUN_TOOL_HOOK: 'off' } }), null);
  assert.equal(decide(ev('npm test', { run_in_background: true }), { runPath: RUN, rules: ALLOW_ALL, env: {} }), null);
  assert.equal(decide({ tool_name: 'Read', tool_input: {} }, { runPath: RUN, rules: ALLOW_ALL, env: {} }), null);
  assert.ok(decide(ev('./scripts/ci.sh'), { runPath: RUN, rules: ALLOW_ALL, env: { RUN_TOOL_HOOK_EXTRA: '^\\./scripts/ci\\.sh' } }));
});

test('bin/hook.mjs: end to end, and the wrapped command runs', () => {
  const hook = new URL('../bin/hook.mjs', import.meta.url).pathname;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-hook-'));
  const event = { ...ev(`cd ${dir} && node -e "console.log('noise'.repeat(50))"`), permission_mode: 'bypassPermissions' };
  // `node -e` is not an executor: no output
  let r = spawnSync('node', [hook], { input: JSON.stringify(event), encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  event.tool_input.command = `cd ${dir} && node --test`;
  fs.writeFileSync(path.join(dir, 'a.test.mjs'), "import t from 'node:test'; t('ok', () => {}); console.log('noise'.repeat(100));\n");
  r = spawnSync('node', [hook], { input: JSON.stringify(event), encoding: 'utf8' });
  const cmd = JSON.parse(r.stdout).hookSpecificOutput.updatedInput.command;
  const ran = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, RUN_TOOL_LOG_DIR: dir } });
  assert.equal(ran.status, 0);
  assert.match(ran.stdout, /^0 \(exit 0; 1 passed; \d+ lines? of output hidden by run-tool; log=\S+\)\n$/);
  // malformed input never blocks the tool call
  r = spawnSync('node', [hook], { input: '{not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('plan: shell state and control flow leave the whole command alone', () => {
  for (const c of ['S=/tmp/x; pnpm test >$S/t.log', 'export CI=1 && npm test', 'for c in test lint; do pnpm run $c; done', '(pnpm test > x; echo $?)', 'A=$(pwd) && npm test', 'if npm test; then echo y; fi', 'f() { npm test; }; f', 'source .env && npm test'])
    assert.equal(plan(c), null, c);
  assert.ok(plan('FOO=1 npm test'));
  assert.ok(plan('npm test && echo ok'));
});

test('hook mode: a success says what happened in one line', async () => {
  const { extract } = await import('../src/extract.mjs');
  assert.equal(extract('a\n\nb\n', { exitCode: 0 }), '0');
  const long = 'some output line number one\n'.repeat(12);
  assert.equal(extract(long, { exitCode: 0, explainSuccess: true, logPath: '/l/x.log' }), '0 (exit 0; 12 lines of output hidden by run-tool; log=/l/x.log)');
  assert.equal(extract('', { exitCode: 0, explainSuccess: true, logPath: '/l/x.log' }), '0 (exit 0, no output)');
  assert.match(decide(ev('npm test'), { runPath: RUN, rules: ALLOW_ALL, env: {} }).hookSpecificOutput.updatedInput.command, / --explain-success --timeout 115 /);
});

// Security review of 0.2.0: each case below was wrapped (and given `allow`) before 0.3.0.
const REVIEW_RULES = { allow: ['Bash(npm test:*)'], ask: [], deny: ['Bash(rm:*)', 'Bash(curl:*)'] };
const REVIEW_CASES = [
  'npm test # note; rm -rf /tmp/x',
  'npm test #note',
  'npm test $(rm -rf x)',
  'npm test `rm -rf x`',
  'npm test "$(rm -rf x)"',
  'npm test <(rm -rf x)',
  'npm test >(cat)',
  'cd "$(touch /tmp/pwn)" && npm test',
  'npm test > ~/.bashrc',
  'npm test >> log.txt',
  'npm test &> out.txt',
  'npm test < input.txt',
  "npm test 2>&1 | awk 'BEGIN{system(\"rm -rf x\")}'",
  'npm test | find . -exec rm {} \;',
  'npm test | tee ~/.bashrc',
  'npm test | sort -o ~/.ssh/authorized_keys',
  'npm test | sort -uo out',
  'npm test | sort --output=out',
  'npm test | uniq - out',
  'npm test | sed -n 1p',
  "npm test $'a\\'; rm -rf x'",
];

test('security: the review cases are left alone in default mode', () => {
  for (const c of REVIEW_CASES) assert.equal(decide(ev(c), { runPath: RUN, rules: REVIEW_RULES, env: {} }), null, c);
});

test('security: comments, substitution and redirects are left alone in bypass and always modes too', () => {
  const none = { allow: [], ask: [], deny: [] };
  for (const c of REVIEW_CASES.slice(0, 12)) {
    assert.equal(decide({ ...ev(c), permission_mode: 'bypassPermissions' }, { runPath: RUN, rules: none, env: {} }), null, c);
    assert.equal(decide(ev(c), { runPath: RUN, rules: none, env: { RUN_TOOL_HOOK: 'always' } }), null, c);
  }
});

test('security: an ask or deny rule on any stage keeps the command unwrapped in every mode', () => {
  const rules = { allow: [], ask: ['Bash(git push:*)'], deny: ['Bash(tail:*)'] };
  for (const pmode of ['default', 'bypassPermissions']) {
    assert.equal(decide({ ...ev('npm test 2>&1 | tail -5'), permission_mode: pmode }, { runPath: RUN, rules, env: {} }), null, pmode);
    assert.equal(decide({ ...ev('npm test && git push'), permission_mode: pmode }, { runPath: RUN, rules, env: {} }), null, pmode);
  }
  assert.ok(decide({ ...ev('npm test'), permission_mode: 'bypassPermissions' }, { runPath: RUN, rules, env: {} }));
});

test('security: safe filters, `2>&1`, `|&` and quoted `#` or `>` still wrap', () => {
  const d = (c) => decide(ev(c), { runPath: RUN, rules: REVIEW_RULES, env: {} });
  for (const c of ['npm test 2>&1 | tail -40', 'npm test |& grep -n FAIL | tail -5', 'npm test | sort | uniq -c | sort -rn', 'npm test | wc -l', "npm test -- -t 'fix #12 > b'", 'npm test -- -t "issue #3"', 'npm test -- --grep=a#b'])
    assert.ok(d(c), c);
  // a filter that can write or run code needs its own allow rule
  assert.ok(decide(ev('npm test | sed -n 1p'), { runPath: RUN, rules: { ...REVIEW_RULES, allow: [...REVIEW_RULES.allow, 'Bash(sed:*)'] }, env: {} }));
});

test('loadRules reads the managed settings path of each platform', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-rules-'));
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm:*)', 'Read(x)'] } }));
  for (const platform of ['linux', 'darwin', 'win32']) assert.deepEqual(loadRules({ cwd: dir, env: {}, home: '/nonexistent', platform }).deny, ['Bash(rm:*)']);
});
