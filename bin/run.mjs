#!/usr/bin/env node
// run [--show-warning] [--explain-success] [--cwd DIR] [--timeout SEC] [--budget CHARS] [--large-output BYTES] -- <command string>
// run --last
import { run, lastLog, DEFAULT_TIMEOUT_SEC } from '../src/exec.mjs';
import { extract, DEFAULT_BUDGET, largeOutputThreshold } from '../src/extract.mjs';

const USAGE = `usage: run [--show-warning] [--explain-success] [--cwd DIR] [--timeout SEC] [--budget CHARS] [--large-output BYTES] -- <command string>
       run --last`;

function fail(msg) {
  process.stderr.write(`run: ${msg}\n${USAGE}\n`);
  process.exit(2);
}

export function parseArgs(argv, env = process.env) {
  const opts = { showWarning: false, explainSuccess: false, cwd: undefined, timeoutSec: DEFAULT_TIMEOUT_SEC, budgetChars: DEFAULT_BUDGET, largeOutputBytes: largeOutputThreshold(env), last: false, command: null };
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
    if (a === '--show-warning') opts.showWarning = true;
    else if (a === '--explain-success') opts.explainSuccess = true;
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
  if (rest.length) opts.command = rest.join(' ');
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
  const r = await run(opts.command, { cwd: opts.cwd, timeoutSec: opts.timeoutSec });
  const out = extract(r.text, {
    exitCode: r.exitCode,
    timedOut: r.timedOut,
    command: opts.command,
    logPath: r.logPath,
    budgetChars: opts.budgetChars,
    showWarning: opts.showWarning,
    explainSuccess: opts.explainSuccess,
    largeOutputBytes: opts.largeOutputBytes,
  });
  process.stdout.write(out + '\n');
  process.exitCode = r.exitCode;
}

main().catch((e) => {
  process.stderr.write(`run: ${e.stack || e.message}\n`);
  process.exit(1);
});
