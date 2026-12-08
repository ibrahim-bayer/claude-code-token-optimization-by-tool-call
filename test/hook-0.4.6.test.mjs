// 0.4.6: a green run says what was skipped, retried or warned about, a git write
// says what it did, and a command that changes state keeps all of its output.
// The Playwright, Jest and Vitest outputs are from real runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { extract, gitLines, WHOLE_MAX_CHARS } from '../src/extract.mjs';
import { signals, signalText } from '../src/signals.mjs';
import { classifySegment, changesState, plan } from '../src/hook.mjs';

const hook = { exitCode: 0, logPath: '/l.log', explainSuccess: true };
const pad = (text) => `${Array.from({ length: 30 }, (_, i) => `compiling module number ${i}`).join('\n')}\n${text}`;
const counts = (text) => signalText(signals(text));

test('each runner summary gives passed and skipped counts', () => {
  const cases = {
    'jest': ['Tests:       1 skipped, 1 todo, 2 passed, 4 total', '2 passed, 1 skipped, 1 todo'],
    'vitest': ['      Tests  2 passed | 1 skipped | 1 todo (4)', '2 passed, 1 skipped, 1 todo'],
    'node tap': ['# tests 95\n# pass 3\n# fail 0\n# skipped 92\n# todo 0', '3 passed, 92 skipped'],
    'node spec': ['ℹ tests 34\nℹ pass 3\nℹ skipped 29\nℹ todo 0', '3 passed, 29 skipped'],
    'playwright flaky': [
      'Running 3 tests using 1 worker\n  ✓  3 flaky.spec.js:4:1 › second try (retry #1) (7ms)\n  1 flaky\n    flaky.spec.js:4:1 › second try ───\n  1 skipped\n  1 passed (1.2s)',
      '2 passed, 1 skipped, 1 retried',
    ],
    'vitest verbose retry': [' ✓ flaky.test.js > second try 6ms (retry x1)\n      Tests  2 passed (2)', '2 passed, 1 retried'],
    'pytest': ['==== 2 passed, 1 skipped, 1 rerun in 0.12s ====', '2 passed, 1 skipped, 1 retried'],
    'mocha': ['  12 passing (40ms)\n  2 pending', '12 passed, 2 skipped'],
    'cargo': ['test result: ok. 5 passed; 0 failed; 2 ignored; 0 measured; 0 filtered out', '5 passed, 2 skipped'],
    'rspec': ['45 examples, 0 failures, 3 pending', '42 passed, 3 skipped'],
    'two packages': ['libs/a test: Tests:       5 passed, 5 total\n@x/b:test: Tests:       2 skipped, 1 passed, 3 total', '6 passed, 2 skipped'],
    'one-word package': ['fe test: Tests:       5 passed, 5 total\nfe test:unit: Tests:       1 passed, 1 total', '6 passed'],
  };
  for (const [name, [text, want]] of Object.entries(cases)) assert.equal(counts(text), want, name);
});

test('a run in which nothing passed says so', () => {
  assert.equal(counts('Tests:       48 skipped, 48 total'), '0 passed, 48 skipped');
  assert.equal(counts('# tests 0\n# pass 0\n# fail 0\n# skipped 0'), '0 passed');
  const jest = pad('Tests:       48 skipped, 48 total');
  assert.match(extract(jest, { ...hook, command: 'npx jest -t zzz' }), /^0 \(exit 0; 0 passed, 48 skipped; \d+ lines of output hidden by run-tool; log=\/l\.log\)$/);
});

test('warnings are counted from the summary or the warning lines, not from mentions', () => {
  assert.equal(counts('  1:2  warning  No magic number\n✖ 4 problems (0 errors, 4 warnings)'), '4 warnings');
  assert.equal(counts(' WARN  using --force\n(node:1) [MONGOOSE] Warning: Duplicate index\nnpm warn deprecated glob@10\n(node:1) DeprecationWarning: punycode'), '4 warnings');
  assert.equal(counts('✓ warns when the token expires\nok 1 - logs a warning\nsrc/warnings.mjs 12ms\nfound 0 warnings'), '');
});

test('the bare form stays 0 for a clean run and names what a clean 0 would hide', () => {
  const bare = { exitCode: 0, logPath: '/l.log' };
  assert.equal(extract('Tests:       42 passed, 42 total', bare), '0');
  assert.equal(extract('Tests:       3 skipped, 42 passed, 45 total', bare), '0 (42 passed, 3 skipped; log=/l.log)');
});

test('a git write keeps the new commit and any commit a rebase dropped', () => {
  const rebase = pad(
    [
      '[detached HEAD 64eb4ef05b] refactor(admin): load settings through query hooks',
      ' 12 files changed, 300 insertions(+)',
      'dropping 4b6bb2ba3ef283e6aff85bd028623a11bb0386b9 test(admin): count domains -- patch contents already upstream',
      'Successfully rebased and updated detached HEAD.',
    ].join('\n'),
  );
  const out = extract(rebase, { ...hook, command: 'git rebase --continue' }).split('\n');
  assert.match(out[1], /^dropping 4b6bb2ba/);
  assert.match(out[2], /^\[detached HEAD 64eb4ef05b\]/);
  assert.equal(out[3], 'Successfully rebased and updated detached HEAD.');
  assert.equal(out.length, 4);
  assert.match(extract(pad('[main 72350252b] test(fe): pin'), { ...hook, command: 'git -C x commit -m y' }), /\n\[main 72350252b\] test\(fe\): pin$/);
  assert.equal(gitLines('[main 72350252b] x', 'npm test'), '');
});

test('migrations, deploys and publishes are left to run as written', () => {
  const state = [
    'npx prisma migrate deploy', 'pnpm run db:migrate', 'pnpm migration:run', 'npm run deploy', 'npm publish', 'pnpm -r publish',
    'make deploy', 'rake db:migrate', 'kubectl -n prod apply -f x.yaml', 'helm upgrade --install a ./c', 'terraform apply -auto-approve',
    'docker push img', 'docker buildx build --push .', './deploy.sh', 'bash scripts/migrate.sh', 'node scripts/deploy.mjs',
    'python manage.py migrate', 'vercel --prod', 'wrangler deploy', 'typeorm migration:run', 'alembic upgrade head',
  ];
  for (const c of state) {
    assert.equal(classifySegment(c), 'read', c);
    assert.ok(changesState(c), c);
    assert.equal(plan(c), null, c);
  }
  const not = [
    'npm test', 'npm install', 'pnpm build', 'pnpm test:migrations', 'pnpm migration:generate', './gradlew assembleRelease',
    'docker compose up -d', 'docker build .', 'git commit -m "deploy"', 'npx eslint src/migrations', 'node --test test/deploy.test.mjs',
    'npx jest migrate', 'kubectl get pods', 'kubectl rollout status deploy/a', 'prettier --write .',
  ];
  for (const c of not) assert.ok(!changesState(c), c);
  assert.deepEqual(plan('npm run build && npm run deploy').map((p) => p.wrap), [true, false]);
});

test('run by hand, a state change still returns all of its output', () => {
  const text = pad('applied 20261208_add_column');
  assert.equal(extract(text, { ...hook, command: 'npx prisma migrate deploy' }), text);
  assert.equal(extract(text, { exitCode: 0, command: 'npm run deploy' }), text);
  assert.equal(extract(text, { exitCode: 1, command: 'npm run deploy' }), `exit=1\n${text}`);
  const huge = 'x'.repeat(WHOLE_MAX_CHARS * 2);
  const out = extract(huge, { ...hook, command: 'make deploy' });
  assert.ok(out.length < WHOLE_MAX_CHARS + 200, String(out.length));
  assert.match(out, /chars cut by run-tool; full log=\/l\.log/);
});
