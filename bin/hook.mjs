#!/usr/bin/env node
// Claude Code PreToolUse hook (matcher: Bash). Reads the hook event on stdin;
// prints a command rewrite for executor commands, nothing otherwise (but one
// message per session when a missing allow rule is why an executor was skipped).
// Any error leaves the command untouched: a broken hook must not block work.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from '../src/hook.mjs';
import { logDir } from '../src/exec.mjs';

const runPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.mjs');
// One small file holds the last session ids that got the hint, so two sessions
// alternating do not repeat it. A failed read or write means no hint (mark says
// false), never an error: the hook must exit 0.
const KEEP = 20;
const seenFile = () => path.join(logDir(), '.hint-session');
const hint = {
  seen: (id) => {
    try {
      return fs.readFileSync(seenFile(), 'utf8').split('\n').includes(id);
    } catch {
      return false;
    }
  },
  mark: (id) => {
    try {
      const f = seenFile();
      let ids = [];
      try {
        ids = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
      } catch {}
      fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
      fs.writeFileSync(f, [...ids, String(id).replace(/\s/g, '')].slice(-KEEP).join('\n'), { mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  },
};
let s = '';
process.stdin.on('data', (d) => (s += d));
process.stdin.on('end', () => {
  try {
    const out = decide(JSON.parse(s), { runPath, hint });
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (e) {
    process.stderr.write(`run-tool hook: ${e.message}\n`);
  }
  process.exit(0);
});
