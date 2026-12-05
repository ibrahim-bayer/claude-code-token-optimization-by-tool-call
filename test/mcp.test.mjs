import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function startServer() {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-mcp-'));
  const child = spawn(process.execPath, [path.join(root, 'bin', 'mcp.mjs')], {
    env: { ...process.env, RUN_TOOL_LOG_DIR: logDir },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  let next = 1;
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const notify = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  const close = () =>
    new Promise((resolve) => {
      child.on('exit', resolve);
      child.stdin.end();
    });
  return { request, notify, close, logDir };
}

test('mcp: initialize, tools/list, tools/call success and failure, ping, unknown method', async () => {
  const s = startServer();
  try {
    const init = await s.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.jsonrpc, '2.0');
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.ok(init.result.capabilities.tools);
    assert.equal(init.result.serverInfo.name, 'run-tool');
    s.notify('notifications/initialized');

    const list = await s.request('tools/list', {});
    assert.equal(list.result.tools.length, 1);
    const tool = list.result.tools[0];
    assert.equal(tool.name, 'run');
    assert.deepEqual(tool.inputSchema.required, ['command']);
    assert.equal(tool.inputSchema.properties.command.type, 'string');
    assert.equal(tool.inputSchema.properties.cwd.type, 'string');
    assert.equal(tool.inputSchema.properties.showWarning.type, 'boolean');
    assert.equal(tool.inputSchema.properties.largeOutputBytes.type, 'number');
    assert.equal(tool.inputSchema.properties.showWarning.default, false);
    assert.equal(tool.inputSchema.properties.timeoutSec.type, 'number');
    assert.equal(tool.inputSchema.properties.timeoutSec.default, 600);
    assert.match(tool.description, /tests, builds/);
    assert.match(tool.description, /Do not use/);
    assert.match(tool.description, /sed -n/);

    const ok = await s.request('tools/call', { name: 'run', arguments: { command: 'echo fine' } });
    assert.deepEqual(ok.result, { content: [{ type: 'text', text: '0' }], isError: false });

    const bad = await s.request('tools/call', { name: 'run', arguments: { command: 'echo "Error: widget missing" >&2; exit 3' } });
    assert.equal(bad.result.isError, true);
    const text = bad.result.content[0].text;
    assert.match(text, /^exit=3\nError: widget missing$/);
    // a short failure carries no log path; the `last` file names it
    const logPath = fs.readFileSync(path.join(s.logDir, 'last'), 'utf8').trim();
    assert.ok(logPath.startsWith(s.logDir));
    assert.equal(fs.readFileSync(logPath, 'utf8'), 'Error: widget missing\n');

    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tool-cwd-'));
    const inDir = await s.request('tools/call', { name: 'run', arguments: { command: 'test -f marker || { pwd; exit 1; }', cwd } });
    assert.equal(inDir.result.isError, true);
    assert.ok(inDir.result.content[0].text.includes(fs.realpathSync(cwd)) || inDir.result.content[0].text.includes(cwd));

    const warn = await s.request('tools/call', { name: 'run', arguments: { command: 'echo "warning: slow disk"', showWarning: true } });
    assert.match(warn.result.content[0].text, /^0\nwarnings: 1 \(1 unique\) log=\S+\nL1: warning: slow disk$/);

    const big = await s.request('tools/call', { name: 'run', arguments: { command: 'seq 1 30000', largeOutputBytes: 1000 } });
    assert.match(big.result.content[0].text, /^0\nwarning: large output: 169 KB, 30000 lines \(over 1 KB; .* log=\S+\.log$/);
    const off = await s.request('tools/call', { name: 'run', arguments: { command: 'seq 1 30000', largeOutputBytes: 0 } });
    assert.equal(off.result.content[0].text, '0');

    const timeout = await s.request('tools/call', { name: 'run', arguments: { command: 'sleep 30', timeoutSec: 0.5 } });
    assert.equal(timeout.result.isError, true);
    assert.match(timeout.result.content[0].text, /^exit=124( .*)? timeout$/);

    const ping = await s.request('ping');
    assert.deepEqual(ping.result, {});

    const unknown = await s.request('resources/list', {});
    assert.equal(unknown.error.code, -32601);

    const badArgs = await s.request('tools/call', { name: 'run', arguments: {} });
    assert.equal(badArgs.error.code, -32602);
  } finally {
    await s.close();
  }
});

test('mcp: notifications/cancelled stops the running command and sends no reply; serverInfo has the package version', async () => {
  const s = startServer();
  const { VERSION } = await import('../src/version.mjs');
  const init = await s.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  assert.equal(init.result.serverInfo.version, VERSION);
  const pidFile = path.join(s.logDir, 'pid');
  let replied = false;
  s.request('tools/call', { name: 'run', arguments: { command: `sleep 30 & echo $! > ${pidFile}; wait` } }).then(() => (replied = true));
  while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf8').trim()) await new Promise((r) => setTimeout(r, 20));
  // the call above is request id 2
  s.notify('notifications/cancelled', { requestId: 2, reason: 'user pressed Esc' });
  const commandPid = Number(fs.readFileSync(pidFile, 'utf8'));
  const deadline = Date.now() + 8000;
  for (;;) {
    try {
      process.kill(commandPid, 0);
    } catch {
      break;
    }
    assert.ok(Date.now() < deadline, 'the cancelled command is still running');
    await new Promise((r) => setTimeout(r, 50));
  }
  // the server still answers, and never answered the cancelled call
  assert.deepEqual((await s.request('ping')).result, {});
  assert.equal(replied, false);
  await s.close();
});
