// Spawn a shell command, merge stdout+stderr in arrival order, enforce a
// timeout on the whole process group, write the cleaned log, apply retention.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clean, toLines } from './clean.mjs';

export { toLines };

export const DEFAULT_TIMEOUT_SEC = 600;
export const KILL_GRACE_MS = 5000;
export const LOG_CAP = { maxBytes: 20 * 1024 * 1024, headBytes: 2 * 1024 * 1024, tailBytes: 18 * 1024 * 1024 };
export const RETENTION = { maxAgeMs: 7 * 24 * 3600 * 1000, maxBytes: 200 * 1024 * 1024 };
// Raw output larger than this is read as head + tail only, to bound memory.
const RAW_READ_LIMIT = 64 * 1024 * 1024;

export function logDir(env = process.env) {
  return env.RUN_TOOL_LOG_DIR || path.join(os.homedir(), '.cache', 'run-tool', 'logs');
}

export function slug(command) {
  const s = command
    .slice(0, 24)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'cmd';
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Cap the cleaned text: keep the first headBytes and last tailBytes (cut at
// line boundaries) with one marker line between. Line numbers after the
// marker no longer match the original output's line numbers.
export function capText(text, cap = LOG_CAP) {
  const size = Buffer.byteLength(text);
  if (size <= cap.maxBytes) return text;
  const buf = Buffer.from(text);
  let headEnd = buf.lastIndexOf(0x0a, cap.headBytes);
  headEnd = headEnd === -1 ? cap.headBytes : headEnd + 1;
  let tailStart = buf.indexOf(0x0a, buf.length - cap.tailBytes);
  tailStart = tailStart === -1 ? buf.length - cap.tailBytes : tailStart + 1;
  if (tailStart < headEnd) tailStart = headEnd;
  const head = buf.subarray(0, headEnd).toString();
  const tail = buf.subarray(tailStart).toString();
  const omittedBytes = tailStart - headEnd;
  const omittedLines = buf.subarray(headEnd, tailStart).toString().split('\n').length - 1;
  const marker = `[run-tool: log capped, ${omittedLines} lines (${omittedBytes} bytes) omitted here; line numbers below are shifted]\n`;
  return head + marker + tail;
}

function readRaw(rawPath) {
  const size = fs.statSync(rawPath).size;
  if (size <= RAW_READ_LIMIT) return fs.readFileSync(rawPath).toString('utf8');
  // Huge output: read a generous head and tail only; capText marks the gap.
  const fd = fs.openSync(rawPath, 'r');
  try {
    const headLen = 4 * 1024 * 1024;
    const tailLen = 36 * 1024 * 1024;
    const head = Buffer.alloc(headLen);
    fs.readSync(fd, head, 0, headLen, 0);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    // head + tail is still above the 20 MB cap, so capText cuts inside the
    // gap and its marker covers it (its omitted-line count is then a lower bound).
    return head.toString('utf8') + '\n' + tail.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

// Only names run-tool writes: the log dir may be a folder with other files.
export const LOG_NAME_RE = /^\d{8}T\d{6}-\d+-[a-z0-9-]+\.log$/;
const RAW_NAME_RE = /^\.raw-(\d+)-\d+-[a-z0-9]+$/;

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// Retention: drop run-tool's logs older than maxAgeMs, then the oldest until
// they total at most maxBytes, and raw files a dead run left behind. `keep`
// paths are never deleted.
export function retain(dir, opts = {}) {
  const { maxAgeMs = RETENTION.maxAgeMs, maxBytes = RETENTION.maxBytes, keep = [], now = Date.now() } = opts;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const entries = names.filter((n) => LOG_NAME_RE.test(n));
  const keepSet = new Set(keep.map((p) => path.resolve(p)));
  const files = [];
  for (const name of entries) {
    const p = path.join(dir, name);
    try {
      const st = fs.statSync(p);
      if (st.isFile()) files.push({ p, mtime: st.mtimeMs, size: st.size });
    } catch {}
  }
  const deleted = [];
  const del = (f) => {
    try {
      fs.unlinkSync(f.p);
      deleted.push(f.p);
      return true;
    } catch {
      return false;
    }
  };
  for (const name of names) {
    const m = RAW_NAME_RE.exec(name);
    if (m && Number(m[1]) !== process.pid && !pidAlive(Number(m[1]))) del({ p: path.join(dir, name) });
  }
  let remaining = [];
  for (const f of files) {
    if (!keepSet.has(path.resolve(f.p)) && now - f.mtime > maxAgeMs) del(f);
    else remaining.push(f);
  }
  remaining.sort((a, b) => a.mtime - b.mtime || a.p.localeCompare(b.p));
  let total = remaining.reduce((s, f) => s + f.size, 0);
  for (const f of remaining) {
    if (total <= maxBytes) break;
    if (keepSet.has(path.resolve(f.p))) continue;
    if (del(f)) total -= f.size;
  }
  return deleted;
}

function groupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function killGroup(pid, sig) {
  try {
    process.kill(-pid, sig);
  } catch {}
}

/**
 * Run a command. Returns { exitCode, timedOut, aborted, signal, logPath, text, lines }.
 * `text` is exactly the content of the log file. `abortSignal` (an AbortSignal)
 * stops the command's whole process group, like a timeout; the log is still
 * written. The library installs no process signal handlers: the caller maps
 * its own signals to the AbortSignal (bin/run.mjs, bin/mcp.mjs).
 */
export async function run(command, opts = {}) {
  const {
    cwd = process.cwd(),
    timeoutSec = DEFAULT_TIMEOUT_SEC,
    env = process.env,
    dir = logDir(env),
    killGraceMs = KILL_GRACE_MS,
    cap = LOG_CAP,
    retention = RETENTION,
    abortSignal,
  } = opts;
  // Logs hold the full output, unmasked: private to the user. A folder that
  // already exists keeps its own mode.
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const started = new Date();
  const rawPath = path.join(dir, `.raw-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const fd = fs.openSync(rawPath, 'w', 0o600);
  let child;
  // node reports a missing cwd as "spawn bash ENOENT", which reads as a missing shell
  let cwdError = null;
  try {
    if (!fs.statSync(cwd).isDirectory()) cwdError = `cwd is not a directory: ${cwd}`;
  } catch {
    cwdError = `cwd does not exist: ${cwd}`;
  }
  try {
    if (cwdError) throw new Error(cwdError);
    child = spawn('bash', ['-o', 'pipefail', '-c', command], {
      cwd,
      env,
      stdio: ['ignore', fd, fd],
      detached: true,
    });
  } catch (e) {
    fs.closeSync(fd);
    fs.writeFileSync(rawPath, cwdError ? `run-tool: ${cwdError}\n` : `run-tool: spawn failed: ${e.message}\n`);
    child = null;
  }

  let exitCode = 127;
  let signal = null;
  let timedOut = false;
  let aborted = false;
  if (child) {
    fs.closeSync(fd);
    const result = await new Promise((resolve) => {
      let timer = null;
      let settled = false;
      const finish = (v) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(v);
      };
      child.on('error', (e) => {
        fs.appendFileSync(rawPath, `run-tool: spawn failed: ${e.message}\n`);
        finish({ code: 127, signal: null });
      });
      // Stop the whole group: SIGTERM, then SIGKILL if it is still alive after the grace period.
      const stop = () => {
        killGroup(child.pid, 'SIGTERM');
        setTimeout(() => {
          if (groupAlive(child.pid)) killGroup(child.pid, 'SIGKILL');
        }, killGraceMs).unref();
      };
      const onAbort = () => {
        aborted = true;
        stop();
      };
      if (abortSignal?.aborted) onAbort();
      else abortSignal?.addEventListener('abort', onAbort, { once: true });
      child.on('exit', (code, sig) => {
        abortSignal?.removeEventListener('abort', onAbort);
        if (!timedOut && !aborted) return finish({ code, signal: sig });
        // Stopped: wait for the group to die (SIGKILL after the grace period).
        const deadline = Date.now() + killGraceMs;
        const poll = () => {
          if (!groupAlive(child.pid)) return finish({ code, signal: sig });
          if (Date.now() >= deadline) {
            killGroup(child.pid, 'SIGKILL');
            return setTimeout(() => finish({ code, signal: sig }), 50);
          }
          setTimeout(poll, 50);
        };
        poll();
      });
      if (timeoutSec > 0 && Number.isFinite(timeoutSec)) {
        timer = setTimeout(() => {
          timedOut = true;
          stop();
        }, timeoutSec * 1000);
      }
    });
    signal = result.signal;
    if (timedOut) exitCode = 124;
    else if (result.code !== null && result.code !== undefined) exitCode = result.code;
    else if (signal) exitCode = 128 + (os.constants.signals[signal] || 0);
  }

  const text = capText(clean(readRaw(rawPath)), cap);
  try {
    fs.unlinkSync(rawPath);
  } catch {}
  const logPath = path.join(dir, `${stamp(started)}-${child?.pid ?? process.pid}-${slug(command)}.log`);
  fs.writeFileSync(logPath, text, { mode: 0o600 });
  const last = path.join(dir, 'last');
  fs.writeFileSync(last, logPath + '\n', { mode: 0o600 });
  fs.chmodSync(last, 0o600); // a pointer from an older version keeps its mode otherwise
  retain(dir, { ...retention, keep: [logPath] });
  return { exitCode, timedOut, aborted, signal, logPath, text, lines: toLines(text) };
}

export function lastLog(env = process.env) {
  try {
    return fs.readFileSync(path.join(logDir(env), 'last'), 'utf8').trim();
  } catch {
    return null;
  }
}
