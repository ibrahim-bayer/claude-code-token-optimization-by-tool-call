import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'run.mjs');

function cli(args, logDir) {
  return spawnSync(process.execPath, [bin, ...args], { env: { ...process.env, RUN_TOOL_LOG_DIR: logDir }, encoding: 'utf8' });
}

test('cli: success prints 0 and exits 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cli-'));
  const r = cli(['--', 'echo lots of output; echo more'], dir);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '0\n');
});

test('cli: failure passes the exit code through and prints the extract', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cli-'));
  const r = cli(['--budget', '500', '--', 'echo "fatal: not a git repository"; exit 128'], dir);
  assert.equal(r.status, 128);
  assert.match(r.stdout, /^exit=128\nfatal: not a git repository\n$/);
});

test('cli: --timeout, --cwd, --show-warning and --last', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cli-'));
  const t = cli(['--timeout', '0.5', '--', 'sleep 20'], dir);
  assert.equal(t.status, 124);
  assert.match(t.stdout, / timeout\n$/);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cwd-'));
  fs.writeFileSync(path.join(cwd, 'here.txt'), 'x');
  assert.equal(cli(['--cwd', cwd, '--', 'test -f here.txt'], dir).status, 0);
  const w = cli(['--show-warning', '--', 'echo "WARN peer dependency missing"'], dir);
  assert.match(w.stdout, /^0\nwarnings: 1 \(1 unique\) log=(\S+)\nL1: WARN peer dependency missing\n$/);
  const logPath = /log=(\S+)/.exec(w.stdout)[1];
  const last = cli(['--last'], dir);
  assert.equal(last.stdout.trim(), logPath);
});

test('cli: missing command is a usage error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cli-'));
  const r = cli(['--'], dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: run/);
});

test('cli: large output warning, --large-output and its env switch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cli-'));
  const cmd = 'head -c 150000 /dev/zero | tr "\\0" "x" | fold -w 100';
  let r = cli(['--', cmd], dir);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^0\nwarning: large output: 15\d KB, 1500 lines .* log=\S+\.log\n$/);
  r = cli(['--large-output', '0', '--', cmd], dir);
  assert.equal(r.stdout, '0\n');
  r = cli(['--large-output', '200000', '--', cmd], dir);
  assert.equal(r.stdout, '0\n');
  r = spawnSync(process.execPath, [bin, '--', cmd], { env: { ...process.env, RUN_TOOL_LOG_DIR: dir, RUN_TOOL_LARGE_OUTPUT_BYTES: '0' }, encoding: 'utf8' });
  assert.equal(r.stdout, '0\n');
});

test('cli: several words are an argument list, each quoted (security review 0.2.0)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cli-'));
  const r = cli(['--', 'printf', '%s\\n', 'a; echo INJECTED'], dir);
  assert.equal(r.status, 0);
  const log = fs.readFileSync(fs.readFileSync(path.join(dir, 'last'), 'utf8').trim(), 'utf8');
  assert.equal(log, 'a; echo INJECTED\n');
  // plain words and an env assignment still run as before
  const env = cli(['--', 'FOO=1', 'bash', '-c', 'test "$FOO" = 1'], dir);
  assert.equal(env.status, 0);
  // one word stays a shell command string
  assert.equal(cli(['--', 'true && false'], dir).status, 1);
});

test('cli: SIGTERM stops the command group, writes the log and exits 128+15', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cli-'));
  const pidFile = path.join(dir, 'pid');
  const child = spawn(process.execPath, [bin, '--', `echo started; sleep 30 & echo $! > ${pidFile}; wait`], { env: { ...process.env, RUN_TOOL_LOG_DIR: dir } });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf8').trim()) await new Promise((r) => setTimeout(r, 20));
  child.kill('SIGTERM');
  const code = await new Promise((r) => child.on('exit', (c) => r(c)));
  assert.equal(code, 143);
  assert.match(stderr, /stopped by SIGTERM; log=\S+/);
  const commandPid = Number(fs.readFileSync(pidFile, 'utf8'));
  // the grace period is 5 s; the command's own SIGTERM default ends it well before
  assert.throws(() => process.kill(commandPid, 0), /ESRCH/);
});
