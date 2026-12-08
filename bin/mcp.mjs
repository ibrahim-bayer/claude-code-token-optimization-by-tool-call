#!/usr/bin/env node
// MCP stdio server (JSON-RPC 2.0, one JSON message per line) exposing one tool: run.
import readline from 'node:readline';
import { run, DEFAULT_TIMEOUT_SEC } from '../src/exec.mjs';
import { extract, LARGE_OUTPUT_BYTES, largeOutputThreshold } from '../src/extract.mjs';
import { VERSION } from '../src/version.mjs';

export const PROTOCOL_VERSION = '2025-06-18';

export const TOOL = {
  name: 'run',
  description: [
    'Run a shell command and get back only what matters: `0` on success (with the counts of skipped or retried tests and warnings when there are any), or on failure a short deterministic extract of the error with L<n> line ranges into the full log on disk.',
    'Use for commands where only pass/fail matters: tests, builds, installs, lint, typecheck, formatters, git commit/push/fetch/rebase/worktree. A command that changes state (migration, deploy, publish) returns its whole output.',
    'Do not use to read files or search code (cat, grep, sed, head, git diff/log/show), or when the stdout is the data you need (curl GET bodies, kubectl get, ls, jq, --help, --json output, logs): use the normal shell for those.',
    "On failure, read more of the log by line range (sed -n 'A,Bp' <log>), never the whole log.",
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'Shell command (run with bash -o pipefail -c).' },
      cwd: { type: 'string', description: 'Working directory. Defaults to the server cwd.' },
      raw: { type: 'boolean', default: false, description: 'Return the whole cleaned output instead of `0` or the error extract. Use when you need the full output of this call.' },
      showWarning: { type: 'boolean', default: false, description: 'On success, also list grouped warnings.' },
      timeoutSec: { type: 'number', default: DEFAULT_TIMEOUT_SEC, description: 'Kill the command after this many seconds (exit 124).' },
      largeOutputBytes: { type: 'number', default: LARGE_OUTPUT_BYTES, description: 'Add a large-output warning line when the output is bigger than this many bytes; 0 turns it off.' },
    },
    required: ['command'],
  },
};

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const error = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

// In-flight tools/call requests: id -> AbortController. A cancelled request
// stops its command's process group and gets no reply (MCP cancellation).
const inflight = new Map();

async function callRun(args = {}, abortSignal) {
  const { command, cwd, raw = false, showWarning = false, timeoutSec = DEFAULT_TIMEOUT_SEC } = args;
  const large = Number(args.largeOutputBytes);
  const largeOutputBytes = args.largeOutputBytes !== undefined && Number.isFinite(large) && large >= 0 ? large : largeOutputThreshold();
  if (typeof command !== 'string' || !command.trim()) throw Object.assign(new Error('`command` must be a non-empty string'), { code: -32602 });
  if (cwd !== undefined && typeof cwd !== 'string') throw Object.assign(new Error('`cwd` must be a string'), { code: -32602 });
  const t = Number(timeoutSec);
  const r = await run(command, { cwd: cwd || process.cwd(), timeoutSec: Number.isFinite(t) && t > 0 ? t : DEFAULT_TIMEOUT_SEC, abortSignal });
  const text = raw ? r.text.replace(/\n$/, '') : extract(r.text, { exitCode: r.exitCode, timedOut: r.timedOut, command, logPath: r.logPath, showWarning: !!showWarning, largeOutputBytes });
  return { content: [{ type: 'text', text }], isError: r.exitCode !== 0 };
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'run-tool', version: VERSION },
      });
    case 'notifications/cancelled':
      inflight.get(params?.requestId)?.abort();
      return;
    case 'notifications/initialized':
      return;
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: [TOOL] });
    case 'tools/call': {
      if (params?.name !== 'run') return error(id, -32602, `unknown tool: ${params?.name}`);
      const ac = new AbortController();
      if (!isNotification) inflight.set(id, ac);
      try {
        const result = await callRun(params.arguments, ac.signal);
        if (!ac.signal.aborted) reply(id, result);
      } catch (e) {
        if (ac.signal.aborted) return;
        if (e.code === -32602) return error(id, -32602, e.message);
        return reply(id, { content: [{ type: 'text', text: `run-tool error: ${e.message}` }], isError: true });
      } finally {
        inflight.delete(id);
      }
      return;
    }
    default:
      if (isNotification) return;
      return error(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pending = new Set();
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') {
    return send({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } });
  }
  const p = handle(msg).catch((e) => {
    if (msg.id !== undefined) error(msg.id, -32603, e.message);
  });
  pending.add(p);
  p.finally(() => pending.delete(p));
});
// The client went away or stopped the server: stop every running command
// (each still writes its log), then exit.
async function shutdown(stopRunning) {
  if (stopRunning) for (const ac of inflight.values()) ac.abort();
  await Promise.allSettled([...pending]);
  process.exit(0);
}
// stdin closing after the last request is normal: finish what is running.
rl.on('close', () => shutdown(false));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => shutdown(true));
