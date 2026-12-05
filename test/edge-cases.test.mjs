import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { extract } from '../src/extract.mjs';

const RUN = new URL('../bin/run.mjs', import.meta.url).pathname;
const logDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-edge-'));
const run = (args, dir) => spawnSync('node', [RUN, ...args], { encoding: 'utf8', env: { ...process.env, RUN_TOOL_LOG_DIR: dir } });

test('binary output is not echoed into the extract', () => {
  const r = run(['--', 'head -c 4000 /dev/urandom; exit 3'], logDir());
  assert.equal(r.status, 3);
  assert.match(r.stdout, /^exit=3 profile=binary /);
  assert.match(r.stdout, /\[binary output: \d+ chars, not shown; see log\]/);
  assert.ok(r.stdout.length < 400);
});

test('a NUL byte marks text as binary, plain unicode does not', () => {
  assert.match(extract('abc\u0000def', { exitCode: 1 }), /profile=binary/);
  assert.match(extract('Hata: çözülemedi ✗ 失败', { exitCode: 1 }), /^exit=1\nHata: çözülemedi/);
});

test('a missing cwd says so instead of "spawn bash ENOENT"', () => {
  const r = run(['--cwd', '/nonexistent/run-tool-dir', '--', 'echo hi'], logDir());
  assert.equal(r.status, 127);
  assert.match(r.stdout, /cwd does not exist: \/nonexistent\/run-tool-dir/);
  assert.doesNotMatch(r.stdout, /spawn bash ENOENT/);
});
