import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, retain, capText, slug, toLines } from '../src/exec.mjs';
import { extract } from '../src/extract.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-test-'));

test('pipefail: `false | cat` exits 1', async () => {
  const r = await run('false | cat', { dir: tmp() });
  assert.equal(r.exitCode, 1);
});

test('stderr is captured and interleaved with stdout in arrival order', async () => {
  const r = await run('echo a; echo b >&2; echo c', { dir: tmp() });
  assert.equal(r.exitCode, 0);
  assert.equal(r.text, 'a\nb\nc\n');
  assert.equal(fs.readFileSync(r.logPath, 'utf8'), 'a\nb\nc\n');
});

test('many interleaved writes keep their order', async () => {
  const r = await run('for i in 1 2 3 4 5 6 7 8 9 10; do echo out$i; echo err$i >&2; done', { dir: tmp() });
  const expected = [];
  for (let i = 1; i <= 10; i++) expected.push(`out${i}`, `err${i}`);
  assert.deepEqual(r.lines, expected);
});

test('timeout gives exit 124, the timeout flag, and leaves no orphan child', async () => {
  const dir = tmp();
  const t0 = Date.now();
  const r = await run('sleep 100 & echo $!; wait', { dir, timeoutSec: 0.5, killGraceMs: 1000 });
  assert.equal(r.exitCode, 124);
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 5000);
  const pid = Number(r.lines[0]);
  assert.ok(pid > 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const out = extract(r.text, { exitCode: r.exitCode, timedOut: r.timedOut, command: 'x', logPath: r.logPath });
  assert.match(out.split('\n')[0], /^exit=124( .*)? timeout$/);
});

test('timeout escalates to SIGKILL when SIGTERM is ignored', async () => {
  const r = await run("trap '' TERM; sleep 100 & echo $!; while :; do sleep 0.05; done", {
    dir: tmp(),
    timeoutSec: 0.3,
    killGraceMs: 300,
  });
  assert.equal(r.exitCode, 124);
  const pid = Number(r.lines[0]);
  await new Promise((res) => setTimeout(res, 100));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('death by signal reports 128 + signo', async () => {
  const r = await run('kill -TERM $$', { dir: tmp() });
  assert.equal(r.exitCode, 128 + os.constants.signals.SIGTERM);
  const r2 = await run('kill -KILL $$', { dir: tmp() });
  assert.equal(r2.exitCode, 128 + 9);
});

test('cwd option is honoured', async () => {
  const d = tmp();
  const r = await run('pwd', { dir: tmp(), cwd: d });
  assert.equal(fs.realpathSync(r.lines[0]), fs.realpathSync(d));
});

test('log file name, cleaned content and the `last` pointer', async () => {
  const dir = tmp();
  const r = await run('printf "\\033[31mred\\033[0m\\n50%%\\r100%%\\n"', { dir });
  const base = path.basename(r.logPath);
  assert.match(base, /^\d{8}T\d{6}-\d+-printf-033-31mred-[a-z0-9-]*\.log$/);
  assert.equal(fs.readFileSync(r.logPath, 'utf8'), 'red\n100%\n');
  assert.equal(fs.readFileSync(path.join(dir, 'last'), 'utf8').trim(), r.logPath);
});

test('slug uses the first 40 chars of the command', () => {
  assert.equal(slug('pnpm exec vitest run src/foo.test.ts --reporter=dot --bail'), 'pnpm-exec-vitest-run-src-foo-test-ts-r');
  assert.equal(slug('***'), 'cmd');
});

test('L<N> refs in the extract equal line N of the real log file', async () => {
  const dir = tmp();
  const script = [
    'for i in $(seq 1 150); do echo "noise line $i: lorem ipsum dolor sit amet, consectetur adipiscing elit"; done',
    'echo "src/app.ts(12,5): error TS2322: Type string is not assignable to type number." ',
    'for i in $(seq 1 150); do echo "more noise $i: sed do eiusmod tempor incididunt ut labore et dolore"; done',
    'echo "Error: something exploded badly" >&2',
    'for i in $(seq 1 40); do echo "trailing $i"; done',
    'exit 2',
  ].join('\n');
  const r = await run(script, { dir });
  assert.equal(r.exitCode, 2);
  const out = extract(r.text, { exitCode: r.exitCode, command: 'x', logPath: r.logPath });
  const fileLines = fs.readFileSync(r.logPath, 'utf8').split('\n');
  const header = out.split('\n')[0];
  assert.match(header, new RegExp(`lines=${r.lines.length} `));
  let checked = 0;
  const body = out.split('\n').slice(1);
  for (let i = 0; i < body.length; i++) {
    const m = /^L(\d+)-L(\d+):$/.exec(body[i]);
    if (!m) continue;
    const a = Number(m[1]);
    // the first line under the range header is log line a (annotations aside)
    const shown = body[i + 1].replace(/ \(×\d+(, also [^)]*)?\)$/, '');
    assert.equal(shown, fileLines[a - 1], `L${a}`);
    checked++;
  }
  assert.ok(checked >= 2, out);
  assert.ok(out.includes('error TS2322'));
  assert.ok(out.includes('Error: something exploded badly'));
});

test('retention deletes logs older than the max age', () => {
  const dir = tmp();
  const old = path.join(dir, 'old.log');
  const fresh = path.join(dir, 'fresh.log');
  const other = path.join(dir, 'notes.txt');
  for (const p of [old, fresh, other]) fs.writeFileSync(p, 'x');
  const eightDays = (Date.now() - 8 * 24 * 3600 * 1000) / 1000;
  fs.utimesSync(old, eightDays, eightDays);
  fs.utimesSync(other, eightDays, eightDays);
  const deleted = retain(dir);
  assert.deepEqual(deleted, [old]);
  assert.ok(fs.existsSync(fresh));
  assert.ok(fs.existsSync(other));
});

test('retention deletes the oldest logs until under the size limit', () => {
  const dir = tmp();
  const now = Date.now() / 1000;
  const names = ['a.log', 'b.log', 'c.log', 'd.log'];
  names.forEach((n, i) => {
    const p = path.join(dir, n);
    fs.writeFileSync(p, 'x'.repeat(100));
    fs.utimesSync(p, now - 100 + i, now - 100 + i);
  });
  const deleted = retain(dir, { maxBytes: 250, keep: [path.join(dir, 'a.log')] });
  // a.log is the oldest but kept (the current log); b and c go
  assert.deepEqual(deleted.map((p) => path.basename(p)), ['b.log', 'c.log']);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.log', 'd.log']);
});

test('run applies retention in the log dir', async () => {
  const dir = tmp();
  const stale = path.join(dir, 'stale.log');
  fs.writeFileSync(stale, 'x');
  const t = (Date.now() - 30 * 24 * 3600 * 1000) / 1000;
  fs.utimesSync(stale, t, t);
  await run('true', { dir });
  assert.equal(fs.existsSync(stale), false);
});

test('log cap keeps head and tail with one marker line', () => {
  const lines = [];
  for (let i = 1; i <= 1000; i++) lines.push(`line ${String(i).padStart(4, '0')}`);
  const text = lines.join('\n') + '\n';
  const capped = capText(text, { maxBytes: 2000, headBytes: 200, tailBytes: 1800 });
  const out = toLines(capped);
  assert.equal(out[0], 'line 0001');
  assert.equal(out[out.length - 1], 'line 1000');
  const markers = out.filter((l) => l.startsWith('[run-tool: log capped'));
  assert.equal(markers.length, 1);
  assert.ok(Buffer.byteLength(capped) < 2200);
  assert.equal(capText('small\n', { maxBytes: 2000, headBytes: 200, tailBytes: 1800 }), 'small\n');
});
