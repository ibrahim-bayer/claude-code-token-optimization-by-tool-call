#!/usr/bin/env node
// Claude Code PreToolUse hook (matcher: Bash). Reads the hook event on stdin;
// prints a command rewrite for executor commands, nothing otherwise.
// Any error leaves the command untouched: a broken hook must not block work.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from '../src/hook.mjs';

const runPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.mjs');
let s = '';
process.stdin.on('data', (d) => (s += d));
process.stdin.on('end', () => {
  try {
    const out = decide(JSON.parse(s), { runPath });
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (e) {
    process.stderr.write(`run-tool hook: ${e.message}\n`);
  }
  process.exit(0);
});
