import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { extract, bodyOf, tailBlock, DEFAULT_BUDGET } from '../src/extract.mjs';
import { toLines, cutLine } from '../src/clean.mjs';
import { pickParser } from '../src/parsers/index.mjs';
import { fixture, fixtureNames, CORPUS } from './helpers.mjs';

const run = (name, opts = {}) => extract(fixture(name), { exitCode: 1, command: '', logPath: '/tmp/x.log', ...opts });

// fixture -> expected profile, lines that must be present, noise that must be absent
const CASES = {
  'tap.txt': {
    profile: 'tap',
    must: ['not ok 62 - computes the order total with tax', '41 !== 42', 'computeTotal (file:///work/widget-shop/src/total.mjs:12:9)', '# fail 1', '# pass 91'],
    mustNot: ['basket rule 30 keeps prices stable', 'shipping rule 12 applies', 'processPendingSubtests'],
  },
  'jest.txt': {
    profile: 'jest-vitest',
    must: ['FAIL src/cart/discount.test.ts', '● Cart › applies the percentage discount before tax', 'Expected: 90', 'Received: 100', 'at Object.toBe (src/cart/discount.test.ts:23:26)', 'Tests:       1 failed, 412 passed, 413 total'],
    mustNot: ['PASS src/catalog/item-90.test.ts', 'PASS src/orders/order-90.test.ts', 'callAsyncCircusFn'],
  },
  'vitest-hydration.txt': {
    profile: 'jest-vitest',
    must: ['× Checkout page > shows the grand total including shipping', "AssertionError: expected '€10.00' to be '€14.50'", 'Test Files  1 failed | 80 passed (81)', 'Tests  1 failed | 242 passed (243)'],
    mustNot: ['hydration', 'Widget90.test.tsx'],
  },
  'playwright.txt': {
    profile: 'playwright',
    must: ['✘  41 [chromium] › checkout.spec.ts:20:5 › checkout › pays with a saved card', 'Error: expect(locator).toBeVisible() failed', "Locator:  getByTestId('payment-confirmed')", '1 failed', '63 passed'],
    mustNot: ['lists widget 70', 'edits profile field 40'],
  },
  'tsc.txt': {
    profile: 'tsc',
    must: ["src/cart/total.ts(14,7): error TS2322: Type 'string' is not assignable to type 'number'.", 'error TS2345', "Type 'undefined' is not assignable to type 'Widget'.", 'ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL'],
    mustNot: ['packages/lib-90 typecheck: Done'],
  },
  'tsc-pretty.txt': {
    profile: 'tsc',
    must: ["src/cart/total.ts:14:7 - error TS2322: Type 'string' is not assignable to type 'number'.", '14   const total: number = formatPrice(sum);', 'src/cart/total.ts:31:18 - error TS2345', 'Found 2 errors'],
    mustNot: ['compiling module 100 of 140', 'emitting declaration 100'],
  },
  'eslint.txt': {
    profile: 'eslint',
    must: ['/work/widget-shop/src/cart/total.ts', "14:7  error  'sum' is not defined", '31:18  error  Unsafe call', '✖ 64 problems (2 errors, 62 warnings)'],
    mustNot: ["'unusedHelper' is defined but never used", '20:3   warning  Unexpected console statement', 'list-60.tsx'],
  },
  'nextjs.txt': {
    profile: 'nextjs-build',
    must: ['Failed to compile.', './src/app/widgets/[id]/page.tsx:12:5', "Type error: Property 'priceCents' does not exist on type 'Widget'.", '> 12 |     <Price value={widget.priceCents} />'],
    mustNot: ['compiling route /widgets/150'],
  },
  'pytest.txt': {
    profile: 'python',
    must: ['_ test_total_with_tax _', 'E       assert 100 == 120', 'tests/test_cart.py:14: AssertionError', 'FAILED tests/test_cart.py::test_total_with_tax - assert 100 == 120', '1 failed, 91 passed in 0.82s'],
    mustNot: ['test_list_widgets_100', 'test_order_flow_100'],
  },
  'python-traceback.txt': {
    profile: 'python',
    must: ['Traceback (most recent call last):', 'File "/work/widget-shop/db/connect.py", line 9, in connect', 'ConnectionRefusedError: cannot reach db.internal:5432'],
    mustNot: ['applying migration 00100_widgets'],
  },
  'go.txt': {
    profile: 'go',
    must: ['--- FAIL: TestCartTotal (0.00s)', 'cart_test.go:31: total mismatch: got 41, want 42', 'FAIL\texample.com/widgetshop/cart\t0.214s'],
    mustNot: ['TestCatalog100 '],
  },
  'go-panic.txt': {
    profile: 'go',
    must: ['panic: runtime error: index out of range [3] with length 3', 'goroutine 7 [running]:', 'example.com/widgetshop/queue.(*Ring).Pop', '/work/widget-shop/queue/ring.go:44'],
    mustNot: ['TestQueue100 '],
  },
  'rust.txt': {
    profile: 'rust',
    must: ['error[E0308]: mismatched types', '--> src/cart.rs:14:24', 'expected `u32`, found `String`', 'error: could not compile `widget-shop`'],
    mustNot: ['Compiling widget-dep-150 '],
  },
  'cargo-test.txt': {
    profile: 'rust',
    must: ['---- cart::tests::total_with_tax stdout ----', "panicked at src/cart.rs:88:9", 'left: 100', 'test result: FAILED. 60 passed; 1 failed'],
    mustNot: ['lists_widget_150 '],
  },
  'pnpm-install.txt': {
    profile: 'npm-pnpm',
    must: ['ERR_PNPM_FETCH_404  GET https://registry.example.test/@widget%2Fmissing-sdk: Not Found - 404'],
    mustNot: ['resolved 1010, reused 1000'],
  },
  'docker.txt': {
    profile: 'docker',
    must: [' > [build 6/9] RUN pnpm --filter web build:', "Error: Cannot find module '@widget/ui/dist/index.js'", 'ERROR: failed to solve: process "/bin/sh -c pnpm --filter web build" did not complete successfully: exit code: 1'],
    mustNot: ['COPY packages/lib-100/package.json'],
  },
  'git.txt': {
    profile: 'git',
    must: ['! [rejected]        main -> main (fetch first)', "error: failed to push some refs to 'example.test:widget/widget-shop.git'", 'hint: Updates were rejected because the remote contains work that you do not'],
    mustNot: ['hint: the same ref.', "hint: See the 'Note about fast-forwards'", 'Counting objects: 30%'],
  },
  'prettier.txt': {
    profile: 'prettier',
    must: ['Checking formatting...', '[warn] src/cart/total.ts', '[warn] src/orders/row.tsx', '[warn] Code style issues found in 2 files.'],
    mustNot: ['vendor/lib-150.js'],
  },
  'generic.txt': {
    profile: 'generic',
    must: ['fatal: could not reach inventory service at http://inventory.internal:8080 (ECONNREFUSED)', 'upstream returned 503', 'widget-sync exited with code 1'],
    mustNot: ['batch 100: 0 errors', 'released lock 100'],
  },
};

test('every fixture has expectations', () => {
  assert.deepEqual(fixtureNames(), Object.keys(CASES).sort());
});

for (const [name, c] of Object.entries(CASES)) {
  test(`parser fixture ${name}: profile ${c.profile}, key lines present, noise absent`, () => {
    const out = run(name);
    const head = out.split('\n')[0];
    assert.match(head, new RegExp(`^exit=1 profile=${c.profile} lines=\\d+ log=/tmp/x.log$`), out);
    for (const m of c.must) assert.ok(out.includes(m), `missing ${JSON.stringify(m)}\n---\n${out}`);
    for (const m of c.mustNot) assert.ok(!out.includes(m), `noise ${JSON.stringify(m)} present\n---\n${out}`);
    assert.ok(bodyOf(out).length <= DEFAULT_BUDGET);
  });
}

test('detection reads content, not the command; the command only breaks ties', () => {
  const lines = toLines(fixture('pytest.txt'));
  assert.equal(pickParser(lines, 'npx jest').winner.name, 'python');
  // `error: ...` alone scores the same for git and rust: the command decides
  const tie = ['error: something went wrong', 'more text'];
  assert.equal(pickParser(tie, 'git push').winner?.name, 'git');
  assert.equal(pickParser(tie, 'cargo build').winner?.name, 'rust');
});

test('pnpm wrapping vitest: the winner runs first, then the npm/pnpm blocks', () => {
  const text = fixture('vitest-hydration.txt') + '\n ELIFECYCLE  Test failed. See above for more details.\n';
  const out = extract(text, { exitCode: 1, logPath: '/tmp/x.log' });
  assert.match(out, /profile=jest-vitest/);
  assert.ok(out.includes('ELIFECYCLE  Test failed'));
});

test('vitest with a hydration warning returns the failing test and summary, not the warning', () => {
  const out = run('vitest-hydration.txt');
  assert.ok(out.includes('FAIL  src/app/checkout/page.test.tsx > Checkout page > shows the grand total including shipping'));
  assert.ok(out.includes('Tests  1 failed | 242 passed (243)'));
  assert.ok(!/hydration/i.test(out), out);
});

test('short path: <= 60 lines within budget is returned whole', () => {
  const text = 'step one\nstep two\nError: config file missing\n  at load (src/config.ts:3:9)\nexit\n';
  const out = extract(text, { exitCode: 2, logPath: '/l.log' });
  assert.equal(out, `exit=2\n${text.trimEnd()}`);
});

test('short path collapses consecutive duplicate lines', () => {
  const out = extract('retrying\nretrying\nretrying\nfailed\n', { exitCode: 1, logPath: '/l.log' });
  assert.equal(out, 'exit=1\nretrying (×3)\nfailed');
});

test('empty failure output gives the header alone; timeout flag in header', () => {
  assert.equal(extract('', { exitCode: 1, logPath: '/l.log' }), 'exit=1');
  assert.equal(extract('', { exitCode: 124, timedOut: true, logPath: '/l.log' }), 'exit=124 timeout');
});

test('short output over the budget takes the long path', () => {
  const text = Array.from({ length: 30 }, (_, i) => `line ${i} ${'x'.repeat(300)}`).join('\n');
  const out = extract(text, { exitCode: 1, logPath: '/l.log' });
  assert.doesNotMatch(out, /profile=short/);
  assert.ok(bodyOf(out).length <= DEFAULT_BUDGET);
});

test('success is exactly 0', () => {
  assert.equal(extract(fixture('jest.txt'), { exitCode: 0 }), '0');
});

test('the tail is always present', () => {
  for (const name of fixtureNames()) {
    for (const budgetChars of [2500, 6000]) {
      const text = fixture(name);
      const lines = toLines(text);
      const out = extract(text, { exitCode: 1, logPath: '/tmp/x.log', budgetChars });
      const t = tailBlock(lines);
      for (let i = t.start; i <= t.end; i++) {
        // stack frames and git hints beyond two are folded by design
        if (!lines[i].trim() || /^\s+at\s/.test(lines[i]) || (/^hint: /.test(lines[i]) && /^hint: /.test(lines[i - 2] || ''))) continue;
        assert.ok(out.includes(cutLine(lines[i])), `${name}@${budgetChars}: tail line ${i + 1} ${JSON.stringify(lines[i])} missing\n${out}`);
      }
    }
  }
});

test('long body: L-ranges in log order, separated by one blank line, refs match lines', () => {
  const text = fixture('tap.txt');
  const lines = toLines(text);
  const body = bodyOf(run('tap.txt', { budgetChars: 2500 }));
  const out = body.split('\n');
  let prev = 0;
  let headers = 0;
  for (let i = 0; i < out.length; i++) {
    const m = /^L(\d+)-L(\d+):$/.exec(out[i]);
    if (!m) continue;
    headers++;
    if (i > 0) assert.equal(out[i - 1], '', 'blocks are separated by one blank line');
    if (i > 1) assert.notEqual(out[i - 2], '', 'only one blank line');
    const [a, z] = [Number(m[1]), Number(m[2])];
    assert.ok(a > prev && z >= a, 'log order');
    prev = z;
    const first = out[i + 1].replace(/ \(×\d+(, also [^)]*)?\)$/, '');
    assert.equal(first, cutLine(lines[a - 1]));
  }
  assert.ok(headers >= 2, body);
});

test('dropped blocks are reported on the last line', () => {
  // many distinct failures, tiny budget
  const parts = [];
  for (let i = 0; i < 40; i++) parts.push(`not ok ${i + 1} - case ${i}`, '  ---', `  error: 'boom number ${i} ${'y'.repeat(60)}'`, '  ...');
  const text = ['TAP version 13', ...parts, '# fail 40'].join('\n');
  const out = extract(text, { exitCode: 1, logPath: '/l.log', budgetChars: 1200 });
  const body = bodyOf(out);
  assert.ok(body.length <= 1200);
  assert.match(body.split('\n').pop(), /^… \+\d+ more blocks \(L\d+-L\d+(, L\d+-L\d+)*(, …)?\) — see log$/);
});

test('shaping: consecutive duplicates, cross-block repeats, frame folding, long lines', () => {
  const frames = Array.from({ length: 8 }, (_, i) => `    at step${i} (/work/app/src/mod${i}.js:${i + 1}:1)`);
  const lib = ['    at run (/work/app/node_modules/runner/index.js:1:1)', '    at process (node:internal/process/task_queues:95:5)'];
  const lines = [
    'TAP version 13',
    ...Array.from({ length: 40 }, (_, i) => `ok ${i + 1} - fine ${i}`),
    'not ok 41 - first',
    '  ---',
    "  error: 'the widget registry is not initialised'",
    '  stack: |-',
    ...frames,
    ...lib,
    '  ...',
    ...Array.from({ length: 40 }, (_, i) => `ok ${i + 42} - fine again ${i}`),
    'not ok 82 - second',
    '  ---',
    "  error: 'the widget registry is not initialised'",
    `  detail: '${'z'.repeat(450)}'`,
    '  ...',
    'retry',
    'retry',
    'retry',
    ...Array.from({ length: 20 }, (_, i) => `ok ${i + 83} - trailing ${i}`),
    '# fail 2',
  ];
  const out = extract(lines.join('\n'), { exitCode: 1, logPath: '/l.log', budgetChars: 3000 });
  // stack folded to 3 project frames
  assert.ok(out.includes('at step0') && out.includes('at step2'));
  assert.ok(!out.includes('at step3') && !out.includes('node_modules/runner'));
  assert.ok(out.includes('    (+7 frames)'), out);
  // repeated message shown once with a back-reference
  const msg = "  error: 'the widget registry is not initialised'";
  assert.equal(out.split(msg).length - 1, 1, out);
  assert.match(out, /initialised' \(×2, also L\d+\)/);
  // long line cut
  assert.ok(out.includes(`  detail: '${'z'.repeat(389)}…(+62 chars)`), out);
  // consecutive duplicates
  assert.ok(out.includes('retry (×3)'));
});

function* allFixtureTexts() {
  for (const name of fixtureNames()) yield [name, fixture(name)];
}

test('budget property: the body never exceeds the budget (fixtures)', () => {
  for (const [name, text] of allFixtureTexts()) {
    for (const budgetChars of [200, 500, 1000, 2000, 6000, 20000]) {
      const out = extract(text, { exitCode: 1, logPath: '/tmp/x.log', budgetChars });
      assert.ok(bodyOf(out).length <= budgetChars, `${name}@${budgetChars}: ${bodyOf(out).length}`);
    }
  }
  // pathological: one enormous line, many enormous lines
  for (const text of ['e'.repeat(100000), Array.from({ length: 500 }, (_, i) => `error ${i} ${'q'.repeat(2000)}`).join('\n')]) {
    for (const budgetChars of [100, 6000]) {
      const out = extract(text, { exitCode: 1, logPath: '/x', budgetChars });
      assert.ok(bodyOf(out).length <= budgetChars);
    }
  }
});

test('budget property: the body never exceeds the budget (corpus failures)', { skip: !fs.existsSync(CORPUS) && 'no corpus' }, () => {
  const records = fs
    .readFileSync(CORPUS, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => r.exit !== 0);
  assert.ok(records.length > 0);
  for (const r of records) {
    const out = extract(r.output, { exitCode: r.exit, command: r.command, logPath: '/tmp/x.log' });
    assert.ok(bodyOf(out).length <= DEFAULT_BUDGET, `${r.id}: ${bodyOf(out).length}`);
  }
});

test('large output: one warning line on success and failure, threshold and switch', () => {
  const big = `${'x'.repeat(99)}\n`.repeat(2000); // 200 KB
  const ok = extract(big, { exitCode: 0, logPath: '/l/a.log' }).split('\n');
  assert.equal(ok[0], '0');
  assert.match(ok[1], /^warning: large output: 200 KB, 2000 lines \(over 100 KB; ~57k tokens to read whole\)\. .* log=\/l\/a\.log$/);
  // an explained success already names the log
  const ex = extract(big, { exitCode: 0, logPath: '/l/a.log', explainSuccess: true }).split('\n');
  assert.equal(ex.length, 2);
  assert.doesNotMatch(ex[1], /log=/);
  // failure: right under the header, inside the budget
  const fail = extract(big, { exitCode: 1, logPath: '/l/a.log' });
  assert.match(fail.split('\n')[1], /^warning: large output: 200 KB/);
  assert.ok(bodyOf(fail).length <= 6000);
  assert.equal(extract(big, { exitCode: 0, largeOutputBytes: 0 }), '0');
  assert.equal(extract(big, { exitCode: 0, largeOutputBytes: 300_000 }), '0');
  assert.equal(extract('small\n', { exitCode: 0 }), '0');
});

test('large output: threshold from the environment', async () => {
  const { largeOutputThreshold, LARGE_OUTPUT_BYTES } = await import('../src/extract.mjs');
  assert.equal(largeOutputThreshold({}), LARGE_OUTPUT_BYTES);
  assert.equal(largeOutputThreshold({ RUN_TOOL_LARGE_OUTPUT_BYTES: '0' }), 0);
  assert.equal(largeOutputThreshold({ RUN_TOOL_LARGE_OUTPUT_BYTES: '5000' }), 5000);
  assert.equal(largeOutputThreshold({ RUN_TOOL_LARGE_OUTPUT_BYTES: 'x' }), LARGE_OUTPUT_BYTES);
});
