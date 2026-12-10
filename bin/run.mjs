#!/usr/bin/env node
// run [--raw] [--show-warning] [--explain-success] [--filtered] [--cwd DIR] [--timeout SEC] [--budget CHARS] [--large-output BYTES] -- <command string>
// run [options] -- <program> <arg>...   (several words: each is one argument, quoted for bash)
// run --last
import os from 'node:os';
import { run, lastLog, DEFAULT_TIMEOUT_SEC } from '../src/exec.mjs';
import { extract, DEFAULT_BUDGET, largeOutputThreshold } from '../src/extract.mjs';

const USAGE = `usage: run-tool [--raw] [--show-warning] [--explain-success] [--filtered] [--cwd DIR] [--timeout SEC] [--budget CHARS] [--large-output BYTES] -- <command string>
       run [options] -- <program> <arg>...
       run --last`;

// One word after `--` is a shell command string, run as written. Several words
// are an argument list, as a shell would have split it: each is quoted, so an
// argument like 'a; b' stays one argument instead of becoming a second command.
const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;
export const quoteArg = (a) => (SAFE_WORD.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
export function commandOf(rest) {
  return rest.length === 1 ? rest[0] : rest.map(quoteArg).join(' ');
}

function fail(msg) {
  process.stderr.write(`run: ${msg}\n${USAGE}\n`);
  process.exit(2);
}

export function parseArgs(argv, env = process.env) {
  const opts = { raw: false, showWarning: false, explainSuccess: false, filtered: false, cwd: undefined, timeoutSec: DEFAULT_TIMEOUT_SEC, budgetChars: DEFAULT_BUDGET, largeOutputBytes: largeOutputThreshold(env), last: false, command: null };
  let i = 0;
  const num = (name, v) => {
    const n = Number(v);
    if (v === undefined || !Number.isFinite(n) || n <= 0) fail(`${name} needs a positive number`);
    return n;
  };
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      i++;
      break;
    }
    if (a === '--raw') opts.raw = true;
    else if (a === '--show-warning') opts.showWarning = true;
    else if (a === '--explain-success') opts.explainSuccess = true;
    else if (a === '--filtered') opts.filtered = true;
    else if (a === '--last') opts.last = true;
    else if (a === '--cwd') opts.cwd = argv[++i] ?? fail('--cwd needs a directory');
    else if (a === '--timeout') opts.timeoutSec = num('--timeout', argv[++i]);
    else if (a === '--budget') opts.budgetChars = Math.floor(num('--budget', argv[++i]));
    else if (a === '--large-output') {
      const v = argv[++i];
      opts.largeOutputBytes = v === '0' ? 0 : Math.floor(num('--large-output', v));
    }
    else if (a === '-h' || a === '--help') {
      process.stdout.write(USAGE + '\n');
      process.exit(0);
    } else break; // first non-option: the command starts here
  }
  const rest = argv.slice(i);
  if (rest.length) opts.command = commandOf(rest);
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.last) {
    const p = lastLog();
    if (!p) {
      process.stderr.write('run: no log yet\n');
      process.exit(1);
    }
    process.stdout.write(p + '\n');
    return;
  }
  if (!opts.command || !opts.command.trim()) fail('missing command');
  // Esc in Claude Code, Ctrl-C or a kill of run stops the command too (it runs
  // in its own process group). A SIGKILL of run cannot be forwarded.
  const ac = new AbortController();
  let caught = null;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      caught ??= sig;
      ac.abort();
    });
  }
  const r = await run(opts.command, { cwd: opts.cwd, timeoutSec: opts.timeoutSec, abortSignal: ac.signal });
  if (caught) {
    process.stderr.write(`run: stopped by ${caught}; log=${r.logPath}\n`);
    process.exit(128 + os.constants.signals[caught]);
  }
  // --raw: the whole cleaned output, as the log holds it, instead of the extract
  const out = opts.raw
    ? r.text.replace(/\n$/, '')
    : extract(r.text, {
        exitCode: r.exitCode,
        timedOut: r.timedOut,
        command: opts.command,
        logPath: r.logPath,
        budgetChars: opts.budgetChars,
        showWarning: opts.showWarning,
        explainSuccess: opts.explainSuccess,
        filtered: opts.filtered,
        largeOutputBytes: opts.largeOutputBytes,
      });
  process.stdout.write(out + '\n');
  process.exitCode = r.exitCode;
}

main().catch((e) => {
  process.stderr.write(`run: ${e.stack || e.message}\n`);
  process.exit(1);
});
