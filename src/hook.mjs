// Claude Code PreToolUse hook: route executor Bash commands (tests, builds,
// installs, lint, git writes) through run, so a success costs one line in context.
// Commands that change state (migrations, deploys, publishes) run as written.
//
// decide(event, opts) -> null (leave the command alone) or the hook output object.
// Pure apart from the rule loader passed in opts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A library host calls decide() without knowing where the package is installed.
const PACKAGED_RUN = fileURLToPath(new URL('../bin/run.mjs', import.meta.url));

// Claude Code checks permissions against the rewritten command, so a user's
// `Bash(npm test:*)` rule no longer matches once the command is wrapped. The
// hook therefore wraps only what the user's own rules already allow (and
// says `allow` for it), or, when the mode skips permission checks, whatever
// no ask or deny rule matches.
const BYPASS_MODES = new Set(['bypassPermissions']);
const NEVER_MODES = new Set(['plan']);

// Programs whose output is the data the agent asked for: never wrapped, even
// as one segment of a pipeline (`npm test | tail` already filters).
const READ_PROGRAMS = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'sed', 'awk', 'gawk',
  'jq', 'yq', 'wc', 'sort', 'uniq', 'cut', 'tr', 'column', 'ls', 'tree', 'find', 'fd', 'stat', 'file', 'diff',
  'cmp', 'xxd', 'od', 'hexdump', 'strings', 'tee', 'nl', 'bat', 'readlink', 'realpath', 'which', 'type',
]);
const GIT_WRITE = new Set([
  'commit', 'push', 'fetch', 'pull', 'rebase', 'merge', 'cherry-pick', 'revert', 'reset', 'checkout', 'switch',
  'restore', 'add', 'rm', 'mv', 'stash', 'worktree', 'clone', 'tag', 'am', 'apply', 'gc', 'submodule',
]);
// Package-manager subcommands that print data rather than run work.
const PM_READ = new Set([
  'list', 'ls', 'll', 'why', 'view', 'info', 'show', 'outdated', 'audit', 'config', 'bin', 'root', 'store',
  'licenses', 'explain', 'search', 'pack', 'help', 'prefix', 'whoami', 'ping', 'doctor', '--version', '-v',
]);
const TOOLS = new Set([
  'jest', 'vitest', 'mocha', 'ava', 'tap', 'playwright', 'cypress', 'tsc', 'vue-tsc', 'eslint', 'prettier',
  'biome', 'oxlint', 'stylelint', 'next', 'nest', 'vite', 'webpack', 'rollup', 'esbuild', 'tsup', 'turbo',
  'nx', 'lerna', 'make', 'cmake', 'ninja', 'mvn', 'gradle', './gradlew', './mvnw', 'ant', 'pytest', 'tox',
  'nox', 'mypy', 'pyright', 'ruff', 'black', 'flake8', 'pylint', 'isort', 'golangci-lint', 'rspec', 'rake',
  'phpunit', 'composer', 'bundle', 'dotnet', 'swift', 'xcodebuild', 'flutter', 'mix', 'sbt', 'bazel', 'prisma',
]);
const PIP_LIKE = new Set(['pip', 'pip3']);
const PY_MODULES = new Set(['pytest', 'unittest', 'pip', 'build', 'mypy', 'ruff', 'black', 'flake8', 'pylint', 'isort', 'tox', 'compileall']);

// A `#` starts a comment only at the start of a word.
const WORD_BREAK = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>']);

/**
 * Split a shell command into segments on && || ; | & and newlines outside
 * quotes. Returns [{ text, op }] where op is the operator that ends the
 * segment ('' for the last). Returns null for input it will not reason about:
 * heredocs, unbalanced quotes, ANSI-C quoting, comments, command or process
 * substitution, and redirects other than `2>&1`.
 *
 * Why the refusals: a wrapped pipeline becomes one quoted argument of `run`,
 * so Claude Code's permission check no longer sees what is nested in it, and
 * a comment would swallow the closing quote and let the rest run unwrapped.
 * A command the hook leaves alone runs exactly as written.
 */
export function splitSegments(cmd) {
  if (/<<-?\s*['"]?\w/.test(cmd)) return null;
  const segs = [];
  let cur = '';
  let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) {
      if (q === '"' && (c === '`' || (c === '$' && cmd[i + 1] === '('))) return null;
      cur += c;
      if (c === '\\' && q === '"' && i + 1 < cmd.length) cur += cmd[++i];
      else if (c === q) q = null;
      continue;
    }
    if (c === '\\' && i + 1 < cmd.length) {
      cur += c + cmd[++i];
      continue;
    }
    if (c === '`') return null;
    if (c === '$' && (cmd[i + 1] === '(' || cmd[i + 1] === "'" || cmd[i + 1] === '"')) return null;
    if (c === '#' && (i === 0 || WORD_BREAK.has(cmd[i - 1]))) return null;
    if (c === '<' || c === '>') {
      if (cmd.startsWith('2>&1', i - 1) && cmd[i - 1] === '2' && (i < 2 || WORD_BREAK.has(cmd[i - 2]))) {
        cur += '>&1';
        i += 2;
        continue;
      }
      return null;
    }
    if (c === "'" || c === '"') {
      q = c;
      cur += c;
      continue;
    }
    const two = cmd.slice(i, i + 2);
    let op = null;
    if (two === '&&' || two === '||') op = two;
    else if (c === '|' && cmd[i + 1] === '&') op = '|&';
    else if (c === '&' && (cmd[i + 1] === '>' || cmd[i - 1] === '>' || cmd[i - 1] === '<')) op = null;
    else if (c === ';' || c === '|' || c === '&' || c === '\n') op = c;
    // A newline with nothing before it is a blank line, or the line break bash
    // allows after `&&`, `||`, `|` and `;`: the operator already ended the
    // segment, so an empty `;` segment here would rewrite to `a && ; b`.
    if (op === '\n' && !cur.trim()) {
      cur = '';
      continue;
    }
    if (op) {
      segs.push({ text: cur.trim(), op });
      cur = '';
      i += op.length - 1;
      continue;
    }
    cur += c;
  }
  if (q) return null;
  segs.push({ text: cur.trim(), op: '' });
  return segs.filter((s, k) => s.text || k < segs.length - 1);
}

// Words of a segment, quote-aware enough to find the program and subcommand.
function words(seg) {
  const out = [];
  const re = /'[^']*'|"(?:\\.|[^"\\])*"|\S+/g;
  let m;
  while ((m = re.exec(seg))) out.push(m[0].replace(/^(['"])(.*)\1$/s, '$2'));
  return out;
}

/** The program and its following words, after env assignments and wrappers. */
export function programOf(seg) {
  let w = words(seg);
  for (;;) {
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w = w.slice(1);
    if (w[0] === 'env') {
      w = w.slice(1);
      while (w.length && (w[0].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) w = w[0] === '-C' || w[0] === '-u' ? w.slice(2) : w.slice(1);
      continue;
    }
    if (w[0] === 'time' || w[0] === 'nice' || w[0] === 'command') {
      w = w.slice(1);
      continue;
    }
    if (w[0] === 'timeout') {
      w = w.slice(1);
      while (w.length && w[0].startsWith('-')) w = w.slice(1);
      w = w.slice(1); // the duration
      continue;
    }
    break;
  }
  // `git -C dir x`, `pnpm -C dir x`, `pnpm --filter pkg x`: drop the option and its value
  if (w.length > 1 && ['git', 'npm', 'pnpm', 'yarn', 'bun'].includes(w[0])) {
    const rest = [];
    for (let i = 1; i < w.length; i++) {
      if (rest.length === 0 && ['-C', '--dir', '--prefix', '--filter', '-F', '--cwd', '-c', '-w', '--workspace'].includes(w[i])) i++;
      else if (rest.length === 0 && w[i].startsWith('-') && w[0] !== 'git') continue;
      else rest.push(w[i]);
    }
    w = [w[0], ...rest];
  }
  return w;
}

// Asked for the output itself, even from an executor: help and version text,
// machine-readable output (`--json`, `--format json`, `--reporter=json`), and
// log records (`docker compose logs`, `pnpm logs`, `make log`).
const RECORD_FLAGS = new Set(['--help', '-h', '--version']);
const JSON_FLAG = /^--?json(=|$)|^--?[\w-]*(format|reporter|output)[\w-]*=(\w+[-:])?json/i;
const JSON_VALUE_FLAG = /^(--?[\w-]*(format|reporter|output)[\w-]*|-o|-f)$/i;

// A dry run and a coverage report are the answer too; `--coverage=false` is not one.
const REPORT_FLAG = /^--(?:dry-run|dryRun|coverage|cov|experimental-test-coverage)(?:=(.*))?$/;
function isReportFlag(x) {
  const m = REPORT_FLAG.exec(x);
  return !!m && !/^(false|0|no|off|none)$/i.test(m[1] ?? '');
}

export function asksForRecords(w) {
  if (w.some((x) => RECORD_FLAGS.has(x) || JSON_FLAG.test(x) || isReportFlag(x))) return true;
  if (w.some((x, i) => i > 0 && /^json/i.test(x) && JSON_VALUE_FLAG.test(w[i - 1]))) return true;
  // a `help` or `log`/`logs` subcommand, script or target among the leading words
  // (only up to the first flag: `npm test -- -t log` is a test filter, not a log)
  const leading = [];
  for (const x of w.slice(1, 4)) {
    if (x.startsWith('-')) break;
    leading.push(x);
  }
  return leading.some((x) => x === 'help' || /(^|:)logs?$/.test(x));
}

// Commands that wait for a person or run until stopped: a one-line `0` after
// the fact says nothing, and the agent needs the live output. Left alone even
// when the program is an executor (`jest --watch`, `git rebase -i`,
// `playwright test --ui`, `docker compose up` without -d).
const INTERACTIVE_FLAG = /^--(interactive|ui|pdb|pdbcls|inspect|inspect-brk|inspect-wait|continuous)(=|$)/;
const GIT_PATCH_CMDS = new Set(['add', 'checkout', 'restore', 'reset', 'stash', 'commit']);
const COMPOSE_FINITE = /^(-d|--detach|--wait|--abort-on-container-(exit|failure)|--exit-code-from(=.*)?)$/;
export function isInteractive(w) {
  const [p, a, b] = w;
  if (w.some((x) => INTERACTIVE_FLAG.test(x) || isWatchFlag(x))) return true;
  if (p === 'playwright' && w.includes('--debug')) return true;
  if ((p === 'gradle' || p === './gradlew') && w.includes('-t')) return true;
  if (p === 'git') {
    if (w.includes('-i') && (a === 'rebase' || a === 'add')) return true;
    if (w.includes('--patch') || (w.includes('-p') && GIT_PATCH_CMDS.has(a))) return true;
  }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(p) && ['update', 'up', 'upgrade', 'upgrade-interactive'].includes(a) && w.includes('-i')) return true;
  if ((p === 'docker' || p === 'podman') && a === 'compose' && b === 'up') return !w.some((x) => COMPOSE_FINITE.test(x));
  return false;
}

// The agent's own opt-out for one call: `RUN_TOOL_RAW=1 pnpm test` runs the
// command as written, with all of its output. Looked for in the leading
// environment assignments of every stage (also after `env`).
const RAW_MARKER = /^RUN_TOOL_RAW=(1|true|yes)$/i;
export function hasRawMarker(seg) {
  for (const x of words(seg)) {
    if (RAW_MARKER.test(x)) return true;
    if (x === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) continue;
    break;
  }
  return false;
}

// A listing form of a git write command: `git stash list|show`, `git worktree
// list`, `git submodule status`, and `git tag` with no name or with -l/-n/--list.
function gitListing(w) {
  const [, a, b] = w;
  if (['list', 'show', 'status', 'summary'].includes(b)) return true;
  if (a === 'stash' && b === 'create') return true; // prints the commit it made
  if (a !== 'tag') return false;
  const args = w.slice(2);
  return args.some((x) => /^(-l|--list|-n\d*|--contains|--no-contains|--points-at|--merged|--no-merged)(=|$)/.test(x)) || !args.some((x) => !x.startsWith('-'));
}

// `-n` is --dry-run only for these: for commit it is --no-verify, for fetch
// --no-tags, for merge --no-stat.
const GIT_N_IS_DRY_RUN = new Set(['add', 'rm', 'mv', 'push']);
const SHORT_N = /^-[a-zA-Z]*n[a-zA-Z]*$/;
// A git write command asked only what it would do, or what a patch holds.
function gitReports(w) {
  const [, a, b] = w;
  if (a === 'apply') return w.some((x) => ['--stat', '--numstat', '--summary'].includes(x));
  return (GIT_N_IS_DRY_RUN.has(a) || (a === 'worktree' && b === 'prune')) && w.some((x) => SHORT_N.test(x));
}

// The script of `run [options] <script>`: the first word that is not an option
// or an option's value. npm's -w names a workspace; pnpm's -w takes no value.
const RUN_VALUE_FLAGS = new Set(['-C', '--dir', '--prefix', '--filter', '-F', '--cwd', '--workspace', '--reporter', '--loglevel']);
function scriptAfterRun(w) {
  let i = 2;
  while (i < w.length && w[i].startsWith('-')) i += RUN_VALUE_FLAGS.has(w[i]) || (w[0] === 'npm' && w[i] === '-w') ? 2 : 1;
  return w[i];
}

/** 'exec' | 'read' | 'cd' | 'wrapped' | 'other' for one segment. */
export function classifySegment(seg, extra = null) {
  const w = programOf(seg);
  // `node_modules/.bin/jest`, `../../node_modules/.bin/tsc`, `/usr/local/bin/make`
  // are the tool they name; `./gradlew` and `./scripts/ci.sh` stay as written.
  if (w[0]?.includes('/') && !TOOLS.has(w[0])) {
    const base = w[0].slice(w[0].lastIndexOf('/') + 1);
    if (TOOLS.has(base)) w[0] = base;
  }
  const [p, a, b] = w;
  if (!p) return 'other';
  if (p === 'cd' || p === 'pushd') return 'cd';
  if (/(^|\/)run\.mjs$/.test(p) || /(^|\/)run\.mjs$/.test(a ?? '') || p === 'run-tool') return 'wrapped';
  if (asksForRecords(w) || isInteractive(w)) return 'read';
  if (extra && extra.test(seg.trim())) return 'exec';
  // a migration or a deploy runs as written: all of its output is the record
  if (stateChange(w)) return 'read';
  if (READ_PROGRAMS.has(p)) return 'read';
  if (p === 'git') return GIT_WRITE.has(a) && !gitListing(w) && !gitReports(w) ? 'exec' : 'read';
  // A runner of another program (`npx tsc`, `pnpm exec jest`, `uv run pytest`,
  // `bundle exec rspec`) is what it runs: `npx tsx script.ts` prints data.
  const inner = delegated(w);
  if (inner) return inner.length ? classifySegment(inner.map(quoteWord).join(' '), extra) : 'other';
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(p)) {
    if (!a) return p === 'yarn' ? 'exec' : 'other';
    if (PM_READ.has(a)) return 'read';
    if (PM_EXEC.has(a)) return 'exec';
    // `npm run x`, `pnpm x`: a script is exec when its name says pass/fail work
    const script = a === 'run' || a === 'run-script' ? scriptAfterRun(w) : a === 'workspace' ? w[3] : a;
    return script && isWorkName(script) && !isWatchName(script) && !/(^|:)(logs?|help)$/.test(script) ? 'exec' : 'other';
  }
  if (p === 'node' || p === 'deno') return w.includes('--test') || a === 'test' ? 'exec' : 'other';
  if (/^python(3(\.\d+)?)?$/.test(p)) return a === '-m' && PY_MODULES.has(b) ? 'exec' : 'other';
  if (PIP_LIKE.has(p)) return ['install', 'uninstall', 'download', 'wheel'].includes(a) ? 'exec' : 'read';
  if (p === 'uv' && a === 'pip') return ['install', 'uninstall', 'sync', 'compile'].includes(b) ? 'exec' : 'other';
  if (p === 'uv' || p === 'poetry' || p === 'pipenv') return ['sync', 'install', 'add', 'remove', 'lock', 'build'].includes(a) ? 'exec' : 'other';
  if (p === 'go') {
    // `go mod graph|why|edit -json` print data; download, tidy, verify, vendor do work
    if (a === 'mod') return ['download', 'tidy', 'verify', 'vendor', 'init'].includes(b) ? 'exec' : 'other';
    return ['build', 'test', 'vet', 'install', 'get', 'generate'].includes(a) ? 'exec' : 'other';
  }
  if (p === 'cargo') return ['build', 'test', 'check', 'clippy', 'fmt', 'install', 'update', 'fetch', 'nextest'].includes(a) ? 'exec' : 'other';
  if (p === 'docker' || p === 'podman') {
    // `build -q` prints only the image id: that is the answer
    const quiet = w.some((x) => x === '-q' || x === '--quiet');
    if (a === 'build') return quiet ? 'read' : 'exec';
    if (a === 'pull' || a === 'push') return 'exec';
    if (a === 'buildx' && b === 'build') return quiet ? 'read' : 'exec';
    if (a === 'compose' && ['build', 'pull', 'up', 'down'].includes(b)) return 'exec';
    return 'other';
  }
  if (p === 'dotnet') return ['build', 'test', 'restore', 'publish', 'format'].includes(a) ? 'exec' : 'other';
  if (!TOOLS.has(p)) return 'other';
  // a watch mode runs until the timeout and hides its output the whole time
  if (w.some(isWatchFlag) || (WATCH_W.has(p) && w.includes('-w'))) return 'other';
  if ((p === 'make' || p === 'ninja') && w.includes('-n')) return 'read'; // dry run
  if (TASK_RUNNERS.has(p)) {
    const targets = taskTargets(w);
    if (targets.some(isWatchName)) return 'other';
    return targets.length && !targets.some(isWorkName) ? 'other' : 'exec';
  }
  const rule = TOOL_RULES[p];
  return !rule || rule(w.slice(1), a, b) ? 'exec' : 'other';
}

// Commands that change state outside the working copy: a database, a cluster, a
// registry, a running service. Their output is the only record of what was
// done, so it is never cut down. Installs, builds, formatters and git writes
// are not in this group.
const STATE_WORDS = new Set(['migrate', 'migration', 'migrations', 'deploy', 'release', 'publish', 'seed', 'rollback', 'provision']);
// `test:migrations`, `assembleRelease` and `migration:generate` only check,
// build or write a file.
const NOT_STATE_WORDS = new Set([
  'test', 'tests', 'spec', 'e2e', 'lint', 'check', 'checks', 'typecheck', 'verify', 'validate', 'build', 'compile',
  'bundle', 'assemble', 'package', 'generate', 'create', 'show', 'status', 'format', 'fmt',
]);
function isStateName(name) {
  if (/(^|:)db:(push|reset)$/.test(name)) return true;
  const parts = splitName(name);
  return parts.some((x) => STATE_WORDS.has(x)) && !parts.some((x) => NOT_STATE_WORDS.has(x));
}

const STATE_VERBS = {
  kubectl: new Set(['apply', 'delete', 'create', 'replace', 'patch', 'scale', 'set', 'rollout', 'drain', 'cordon', 'uncordon', 'label', 'annotate', 'run', 'expose', 'autoscale', 'taint']),
  helm: new Set(['install', 'upgrade', 'rollback', 'uninstall', 'delete', 'push']),
  terraform: new Set(['apply', 'destroy', 'import']),
  tofu: new Set(['apply', 'destroy', 'import']),
  pulumi: new Set(['up', 'destroy', 'import', 'refresh']),
  alembic: new Set(['upgrade', 'downgrade', 'stamp']),
  flyway: new Set(['migrate', 'clean', 'repair', 'undo', 'baseline']),
  liquibase: new Set(['update', 'rollback']),
  gem: new Set(['push']),
  twine: new Set(['upload']),
};
const DEPLOY_CLIS = new Set(['vercel', 'netlify', 'fly', 'flyctl', 'wrangler', 'serverless', 'sls', 'cdk', 'sam', 'firebase', 'gcloud', 'heroku', 'railway']);
const INTERPRETERS = /^(node|bash|sh|zsh|ruby|php|python(3(\.\d+)?)?|tsx|ts-node)$/;

// w is programOf() of one segment, already unwrapped from npx, pnpm exec etc.
function stateChange(w) {
  const [p, a, b] = w;
  if (!p) return false;
  const base = p.slice(p.lastIndexOf('/') + 1);
  const rest = w.slice(1);
  if (base === 'kubectl' || base === 'helm') {
    // flags may come first: `kubectl -n prod apply`, `helm --kube-context x upgrade`
    const verbs = STATE_VERBS[base];
    const i = rest.findIndex((x) => verbs.has(x));
    return i >= 0 && !(rest[i] === 'rollout' && ['status', 'history'].includes(rest[i + 1]));
  }
  if (STATE_VERBS[base]) return rest.some((x) => STATE_VERBS[base].has(x));
  if (base === 'ansible-playbook') return !rest.some((x) => x === '--check' || x === '--syntax-check' || x.startsWith('--list-'));
  if (DEPLOY_CLIS.has(base)) {
    if (base === 'vercel' && (!a || a.startsWith('--prod'))) return true;
    return rest.some((x) => x === 'deploy' || x === 'publish' || x === 'destroy');
  }
  if (base === 'prisma') return (a === 'migrate' && ['deploy', 'dev', 'reset', 'resolve'].includes(b)) || (a === 'db' && ['push', 'seed', 'execute'].includes(b));
  if (base === 'typeorm' || base === 'knex' || base === 'sequelize' || base === 'sequelize-cli' || base === 'rails') return rest.some(isStateName);
  // `docker compose up` stays an ordinary executor: mostly a local stack
  if (base === 'docker' || base === 'podman') return a === 'push' || (a === 'stack' && b === 'deploy') || (a === 'buildx' && rest.includes('--push'));
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(base)) {
    const script = a === 'run' || a === 'run-script' ? scriptAfterRun(w) : a === 'workspace' ? w[3] : a;
    return !!script && isStateName(script);
  }
  if (base === 'cargo' || base === 'poetry') return a === 'publish';
  if (base === 'dotnet') return a === 'nuget' && b === 'push';
  if (TASK_RUNNERS.has(p) || base === 'just') return taskTargets(w).some(isStateName);
  if (INTERPRETERS.test(base)) {
    if (w.includes('--test') || w.includes('-c') || w.includes('-e') || w.includes('-n')) return false;
    const i = rest.findIndex((x) => !x.startsWith('-'));
    if (i < 0) return false;
    const file = rest[i].slice(rest[i].lastIndexOf('/') + 1);
    if (file === 'manage.py') return rest[i + 1] === 'migrate';
    return isStateName(file.replace(/\.[a-z]+$/, ''));
  }
  // `./deploy.sh`, `scripts/migrate`
  return p.includes('/') && isStateName(base.replace(/\.[a-z]+$/, ''));
}

/** True when any part of the command changes state outside the working copy. */
export function changesState(command) {
  const one = (seg) => {
    const w = programOf(seg);
    if (asksForRecords(w)) return false;
    const inner = delegated(w);
    if (inner) return inner.length > 0 && one(inner.map(quoteWord).join(' '));
    return stateChange(w);
  };
  return (splitSegments(command) ?? [{ text: command }]).some((s) => one(s.text));
}

// Words in a script, make target or build task name that mean pass/fail work.
// A name without one (`dev`, `start`, `db:dump`, `print-env`) may print data
// or serve forever: it is left alone.
const WORK_WORDS = new Set([
  'test', 'tests', 'spec', 'specs', 'unit', 'e2e', 'integration', 'coverage', 'build', 'compile', 'bundle', 'dist',
  'all', 'lint', 'typecheck', 'tsc', 'check', 'checks', 'format', 'fmt', 'prettier', 'eslint', 'stylelint', 'verify',
  'validate', 'ci', 'install', 'clean', 'migrate', 'migration', 'migrations', 'deploy', 'package', 'assemble',
  'release', 'publish', 'generate', 'codegen',
]);
// A script or target that watches or serves (`test:watch`, `serve`) runs until
// stopped, whatever else its name says.
const WATCH_WORDS = new Set(['watch', 'watchall', 'serve']);
export function isWatchName(name) {
  return splitName(name).some((x) => WATCH_WORDS.has(x));
}
// `--watch`, `--watchAll`, `--watch=true`; but not `--watch=false` or `=0`.
export function isWatchFlag(x) {
  const m = /^--watch(All)?(?:=(.*))?$/.exec(x);
  return !!m && !/^(false|0|no|off)$/i.test(m[2] ?? '');
}
const splitName = (name) =>
  name
    .split(/[:\-_.\/@+]+/)
    .flatMap((x) => x.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' '))
    .map((x) => x.toLowerCase());
export function isWorkName(name) {
  return splitName(name).some((x) => WORK_WORDS.has(x));
}

// Package-manager subcommands that do work (anything else is a script name).
const PM_EXEC = new Set([
  'install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'un', 'update', 'up', 'upgrade', 'test', 't', 'tst',
  'publish', 'prune', 'dedupe', 'rebuild', 'rb', 'link', 'ln', 'unlink', 'import', 'fetch',
]);

// Runners that run another program: the words of that program, [] when it is
// missing, or null when w is not such a runner.
const RUNNER_VALUE_FLAGS = new Set(['-p', '--package', '-c', '--call', '--with', '--from', '--python', '--group', '--extra']);
function delegated(w) {
  const [p, a] = w;
  let start = -1;
  if (p === 'npx' || p === 'bunx') start = 1;
  else if (['npm', 'pnpm', 'yarn', 'bun'].includes(p) && ['exec', 'x', 'dlx'].includes(a)) start = 2;
  else if (['uv', 'poetry', 'pipenv', 'pdm', 'hatch'].includes(p) && a === 'run') start = 2;
  else if (p === 'uvx' || p === 'pipx') start = p === 'pipx' ? (a === 'run' ? 2 : -1) : 1;
  else if (p === 'bundle' && a === 'exec') start = 2;
  if (start < 0) return null;
  const rest = w.slice(start);
  let i = 0;
  while (i < rest.length && rest[i].startsWith('-')) i += RUNNER_VALUE_FLAGS.has(rest[i]) ? 2 : 1;
  return rest.slice(i);
}
const quoteWord = (x) => (/^[\w@%+=:,./-]+$/.test(x) ? x : shq(x));

// Task runners: exec with no target (the default one), or with a work target.
// `make print-vars`, `gradle dependencies`, `mvn dependency:tree`, `nx graph`,
// `bazel query` print data.
const TASK_RUNNERS = new Set(['make', 'ninja', 'mvn', './mvnw', 'gradle', './gradlew', 'rake', 'turbo', 'nx', 'lerna', 'bazel', 'sbt']);
const TASK_VALUE_FLAGS = new Set(['-C', '-f', '--file', '--directory', '-I', '-o', '-W', '-j', '-l', '-pl', '--projects', '-p', '--project', '--filter', '--scope', '-t', '--target', '--targets']);
const TASK_VERBS = new Set(['run', 'run-many', 'affected', 'exec']);
function taskTargets(w) {
  const out = [];
  for (let i = 1; i < w.length; i++) {
    const x = w[i];
    if (TASK_VALUE_FLAGS.has(x)) {
      // nx/turbo `-t test`: the value is the target
      if (['-t', '--target', '--targets'].includes(x) && w[i + 1]) out.push(w[i + 1]);
      i++;
    } else if (!x.startsWith('-') && !x.includes('=') && !/^\d+$/.test(x) && !TASK_VERBS.has(x) && !x.startsWith('//')) out.push(x);
  }
  return out;
}

const WATCH_W = new Set(['tsc', 'vue-tsc', 'rollup', 'webpack', 'tsup']);

// Tools with a server, interactive or data mode: exec only for these forms.
const TOOL_RULES = {
  next: (_, a) => ['build', 'lint'].includes(a),
  vite: (_, a) => a === 'build',
  nest: (_, a) => a === 'build',
  webpack: (_, a) => !['serve', 'watch', 'info'].includes(a),
  playwright: (_, a) => ['test', 'install', 'install-deps'].includes(a),
  cypress: (_, a) => ['run', 'install', 'verify'].includes(a),
  vitest: (args, a) => !['list', 'dev', 'watch'].includes(a),
  jest: (args) => !args.some((x) => ['--listTests', '--showConfig'].includes(x)),
  tsc: (args) => !args.some((x) => ['--showConfig', '--listFiles', '--listFilesOnly', '--explainFiles', '--diagnostics', '--extendedDiagnostics', '--traceResolution'].includes(x)),
  'vue-tsc': (args) => !args.some((x) => x === '--showConfig'),
  eslint: (args) => !args.some((x) => /^--print-config/.test(x)),
  // without --check/--write, prettier prints the formatted file
  prettier: (args) => args.some((x) => ['--check', '-c', '--write', '-w', '--list-different', '-l'].includes(x)),
  pytest: (args) => !args.some((x) => ['--collect-only', '--co', '--fixtures', '--markers'].includes(x)),
  composer: (_, a) => !a || ['install', 'update', 'require', 'remove', 'dump-autoload', 'dumpautoload', 'validate'].includes(a) || isWorkName(a),
  bundle: (_, a) => !a || ['install', 'update', 'add', 'check', 'lock'].includes(a),
  flutter: (_, a, b) => ['test', 'build', 'analyze', 'clean', 'format'].includes(a) || (a === 'pub' && ['get', 'upgrade', 'add', 'remove', 'downgrade'].includes(b)),
  swift: (_, a, b) => ['build', 'test'].includes(a) || (a === 'package' && ['resolve', 'update', 'clean'].includes(b)),
  xcodebuild: (args) => !args.some((x) => ['-list', '-showBuildSettings', '-showsdks', '-version', '-showdestinations'].includes(x)),
  mix: (_, a) => !!a && (['deps.get', 'deps.compile'].includes(a) || isWorkName(a)),
  biome: (_, a) => ['check', 'lint', 'format', 'ci'].includes(a),
  ruff: (_, a) => ['check', 'format'].includes(a),
  // generate and migrations do work; `migrate status`, `studio` print or serve
  prisma: (_, a, b) => a === 'generate' || (a === 'migrate' && ['deploy', 'dev', 'reset'].includes(b)) || (a === 'db' && ['push', 'seed'].includes(b)),
};

const SHELL_STATE =
  /^(?:[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=\S*\s*$|[A-Za-z_][A-Za-z0-9_]*=(?:\$\(|`|'|")|(?:export|local|declare|typeset|readonly|unset|set|shopt|source|\.|alias|trap|read|eval|exec|function|for|while|until|if|then|else|elif|do|done|fi|case|esac|select)\b|[({}]|\w+\s*\(\)\s*\{?)/;

/**
 * false for a filter that can stop reading before its input ends (`head`,
 * `grep -q`, `grep -m 1`, `sed 5q`, `awk '{exit}'`). Unwrapped, such a
 * pipeline exits with the filter's 0; under run's pipefail the executor's
 * SIGPIPE (141) or EPIPE failure would turn a pass into a failure.
 */
export function readsToEnd(stage) {
  const w = words(stage.replace(/\s2>&1$/, ''));
  const [p, ...args] = w;
  if (p === 'head') return false;
  if (['grep', 'egrep', 'fgrep', 'rg'].includes(p))
    return !args.some((a) => /^--(quiet|silent|max-count|files-with(out)?-match(es)?)\b/.test(a) || /^-[^-]*[qmlL]/.test(a));
  if (p === 'sed') return !args.some((a) => !a.startsWith('-') && /(^|[;}\s\d$/])[qQ](\s|;|}|\d|$)/.test(a));
  if (p === 'awk' || p === 'gawk') return !args.some((a) => /\bexit\b/.test(a));
  return true;
}

const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
const DEFAULT_BASH_TIMEOUT_MS = 120000;
const MAX_BASH_TIMEOUT_MS = 600000;
const TIMEOUT_MARGIN_SEC = 5;

/**
 * The Bash tool's limit for this call: the call's own `timeout`, else
 * BASH_DEFAULT_TIMEOUT_MS, else 120 s; a call's `timeout` is capped at
 * BASH_MAX_TIMEOUT_MS (else 600 s, or the default when that is higher).
 */
export function bashTimeoutMs(requested, env = process.env) {
  const pos = (v) => (Number(v) > 0 ? Number(v) : 0);
  const dflt = pos(env.BASH_DEFAULT_TIMEOUT_MS) || DEFAULT_BASH_TIMEOUT_MS;
  const max = pos(env.BASH_MAX_TIMEOUT_MS) || Math.max(MAX_BASH_TIMEOUT_MS, dflt);
  return pos(requested) ? Math.min(pos(requested), max) : dflt;
}

/**
 * Plan for one command: the pipelines it is made of, each with `wrap` set
 * when it runs through run, or null when nothing is wrapped.
 *
 * Each pipeline is wrapped on its own, so `a; b` keeps a's failure visible
 * (one wrapper around both would report only b's exit code), and `cd`, reads
 * and anything unknown stay in the outer shell untouched. A pipeline is
 * wrapped when it starts with an executor and every later stage is a filter
 * (`npm test 2>&1 | tail -80`): run's pipefail then reports the executor's
 * exit code, and a success shows what the filters chose when it fits the budget.
 */
export function plan(command, extra = null) {
  const segs = splitSegments(command);
  if (!segs || !segs.length) return null;
  // a `&` puts work in the background: leave the whole command alone
  if (segs.some((s) => s.op === '&')) return null;
  if (segs.some((s) => hasRawMarker(s.text))) return null;
  // A wrapped pipeline runs in a new bash: it cannot see a shell variable or
  // function set earlier in the command, and control flow would be cut apart.
  if (segs.some((s) => SHELL_STATE.test(s.text))) return null;
  const kinds = segs.map((s) => classifySegment(s.text, extra));
  if (kinds.includes('wrapped')) return null;
  const pipelines = [];
  let cur = null;
  segs.forEach((s, k) => {
    if (!cur) cur = { stages: [], kinds: [], op: '' };
    cur.stages.push(s.text);
    cur.kinds.push(kinds[k]);
    if (s.op === '|' || s.op === '|&') cur.stages[cur.stages.length - 1] += s.op === '|&' ? ' 2>&1' : '';
    else {
      cur.op = s.op;
      pipelines.push(cur);
      cur = null;
    }
  });
  for (const p of pipelines) {
    p.text = p.stages.join(' | ');
    p.wrap = p.kinds[0] === 'exec' && p.kinds.slice(1).every((k) => k === 'read') && p.stages.slice(1).every(readsToEnd);
  }
  if (!pipelines.some((p) => p.wrap)) return null;
  return pipelines;
}

// Claude Code rule `Bash(x)`: `x:*` or `x *` is a prefix match, `*` elsewhere a
// wildcard, anything else exact. Returns a predicate over one segment.
function ruleMatcher(rule) {
  const m = /^Bash(?:\((.*)\))?$/s.exec(rule.trim());
  if (!m) return null;
  if (m[1] === undefined || m[1] === '*' || m[1] === '') return () => true;
  const r = m[1];
  if (r.endsWith(':*')) {
    const pre = r.slice(0, -2);
    return (s) => s === pre || s.startsWith(pre + ' ');
  }
  if (r.includes('*')) {
    const rx = new RegExp('^' + r.split('*').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 's');
    return (s) => rx.test(s);
  }
  return (s) => s === r;
}

/** Read Bash allow/ask/deny rules from the settings files Claude Code loads. */
const MANAGED_SETTINGS = {
  darwin: '/Library/Application Support/ClaudeCode/managed-settings.json',
  win32: 'C:\\Program Files\\ClaudeCode\\managed-settings.json',
};

export function loadRules({ cwd = process.cwd(), env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const project = env.CLAUDE_PROJECT_DIR || cwd;
  const files = [
    MANAGED_SETTINGS[platform] ?? '/etc/claude-code/managed-settings.json',
    path.join(home, '.claude', 'settings.json'),
    path.join(project, '.claude', 'settings.json'),
    path.join(project, '.claude', 'settings.local.json'),
  ];
  const rules = { allow: [], ask: [], deny: [] };
  for (const f of files) {
    let j;
    try {
      j = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      continue;
    }
    for (const k of Object.keys(rules)) for (const r of j?.permissions?.[k] ?? []) if (typeof r === 'string' && /^Bash\b/.test(r)) rules[k].push(r);
  }
  return rules;
}

// Filters that only read stdin and write stdout: the stages after a wrapped
// executor that need no allow rule. Anything that can write a file or run a
// program (awk, sed, find, tee, xargs, sort -o, rg --pre) needs one.
const SAFE_FILTERS = new Set(['head', 'tail', 'grep', 'egrep', 'fgrep', 'wc', 'cut', 'tr', 'uniq', 'column', 'nl', 'sort']);

// Per filter: flags whose value is the next word, flags refused outright
// (they read a file, recurse into a directory or write one), and how many
// operands are not files (grep's pattern, tr's sets). Any other operand is a
// file: the filter would then read more than the executor's output.
const FILTER_ARGS = {
  head: { value: ['-n', '-c', '--lines', '--bytes'], operands: 0 },
  tail: { value: ['-n', '-c', '--lines', '--bytes', '-s', '--sleep-interval', '--pid'], operands: 0 },
  grep: { value: ['-e', '--regexp', '-m', '--max-count', '-A', '-B', '-C', '--after-context', '--before-context', '--context', '--color', '--colour', '--label'], refuse: /^(-[^-]*[frRd]|--(file|recursive|dereference-recursive|directories|devices|include|exclude|exclude-dir|exclude-from)\b)/, operands: 1 },
  wc: { value: [], refuse: /^--files0-from/, operands: 0 },
  cut: { value: ['-d', '-f', '-b', '-c', '--delimiter', '--fields', '--bytes', '--characters', '--output-delimiter'], operands: 0 },
  tr: { value: [], operands: 2 },
  uniq: { value: ['-f', '-s', '-w', '--skip-fields', '--skip-chars', '--check-chars'], operands: 0 },
  column: { value: ['-s', '-c', '-o', '--separator', '--output-width', '--output-separator', '-N', '--table-columns'], operands: 0 },
  nl: { value: ['-b', '-d', '-f', '-h', '-i', '-l', '-n', '-s', '-v', '-w'], operands: 0 },
  sort: { value: ['-k', '-t', '-S', '--key', '--field-separator', '--buffer-size'], refuse: /^(-[^-]*[oT]|--(output|compress-program|temporary-directory|files0-from|random-source)\b)/, operands: 0 },
};
FILTER_ARGS.egrep = FILTER_ARGS.grep;
FILTER_ARGS.fgrep = FILTER_ARGS.grep;

export function isSafeFilter(stage) {
  const w = words(stage.replace(/\s2>&1$/, ''));
  const spec = FILTER_ARGS[w[0]];
  if (!SAFE_FILTERS.has(w[0]) || !spec) return false;
  const args = w.slice(1);
  let operands = 0;
  let patternGiven = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-') continue; // stdin
    if (a === '--') {
      operands += args.length - i - 1;
      break;
    }
    if (a.startsWith('-') && a !== '-') {
      if (spec.refuse?.test(a)) return false;
      if (spec.value.includes(a)) {
        if (a === '-e' || a === '--regexp') patternGiven = true;
        i++;
      } else if (/^--regexp=/.test(a) || (/^-e./.test(a) && w[0].endsWith('grep'))) patternGiven = true;
      continue;
    }
    operands++;
  }
  const allowed = w[0].endsWith('grep') && patternGiven ? 0 : spec.operands;
  return operands <= allowed;
}

// The forms of a stage an ask or deny rule is tested against. Claude Code may
// match a rule after dropping env assignments, wrappers (`timeout 60`, `env`,
// `nice`) or extra spaces; the hook cannot see its matcher, so it blocks when
// any of these forms matches. Blocking only means the command runs unwrapped.
function ruleForms(stage) {
  const t = stage.trim();
  const noFd = t.replace(/\s+2>&1$/, '');
  const forms = new Set([t, noFd, noFd.replace(/\s+/g, ' ')]);
  const w = programOf(noFd);
  if (w.length) forms.add(w.join(' '));
  // programOf drops `git -C dir`, `pnpm --filter x`; keep the unstripped words too
  const bare = words(noFd);
  while (bare.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(bare[0]) || ['env', 'time', 'nice', 'command', 'nohup', 'stdbuf'].includes(bare[0]))) bare.shift();
  if (bare.length) forms.add(bare.join(' '));
  return [...forms];
}

/** true when a stage of any pipeline matches an ask or deny rule. */
export function blockedByRules(pipelines, rules) {
  const block = [...rules.ask, ...rules.deny].map(ruleMatcher).filter(Boolean);
  return pipelines.some((p) => p.stages.some((stage) => ruleForms(stage).some((form) => block.some((f) => f(form)))));
}

/**
 * true when the user's rules allow every stage of every pipeline and none is
 * asked or denied. The hook's `allow` covers the whole rewritten command, so
 * unwrapped parts must pass too; only `cd` and safe filters after a wrapped
 * executor (they read its output, nothing else) need no rule.
 */
export function allowedByRules(pipelines, rules) {
  return !blockedByRules(pipelines, rules) && firstUnallowedStage(pipelines, rules) === null;
}

/**
 * Every stage of the plan that no allow rule covers, in order. `executor` marks
 * the stage a wrapped pipeline starts with: the only kind a rule is suggested for.
 */
export function unallowedStages(pipelines, rules) {
  const allow = rules.allow.map(ruleMatcher).filter(Boolean);
  const out = [];
  for (const p of pipelines) {
    for (let k = 0; k < p.stages.length; k++) {
      const t = p.stages[k].trim();
      if (!t) continue;
      if (p.wrap && k > 0 && isSafeFilter(t)) continue;
      if (classifySegment(t) === 'cd' || allow.some((f) => f(t))) continue;
      out.push({ stage: t, executor: p.wrap && k === 0 });
    }
  }
  return out;
}

/** The first stage of the plan that no allow rule covers, or null. */
export function firstUnallowedStage(pipelines, rules) {
  return unallowedStages(pipelines, rules)[0]?.stage ?? null;
}

/**
 * The allow rule that would let the hook wrap this executor: `Bash(npm test:*)`,
 * or null when that rule would not match the command as written (`timeout 60
 * npm test`, `env CI=1 pnpm test`, `git -C dir commit`): the user must then
 * write a rule that matches the command itself.
 */
export function suggestRule(stage) {
  const raw = stage.replace(/\s2>&1$/, '');
  const w = programOf(raw);
  if (!w.length) return null;
  const flag = w[1]?.startsWith('-');
  let n = 1;
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(w[0]) && w[1] === 'run') n = 3;
  else if (w[1] === '-m') n = 3; // python -m pytest
  else if (!flag || ['node', 'deno', 'bun'].includes(w[0])) n = w[1] ? 2 : 1;
  const rule = `Bash(${w.slice(0, n).join(' ')}:*)`;
  const matches = ruleMatcher(rule);
  return matches && matches(raw.trim()) ? rule : null;
}

// What a message may show of a command: the program and its subcommand
// (`npm test`, `pnpm run build:libs`), never a flag, an argument, an env
// assignment or a control character (`--token=…`, a URL with a password).
const PLAIN_WORD = /^[A-Za-z0-9_.:@+\/-]+$/;
function programText(stage) {
  const w = programOf(stage.replace(/\s2>&1$/, ''));
  const shown = [];
  const max = ['npm', 'pnpm', 'yarn', 'bun'].includes(w[0]) && w[1] === 'run' ? 3 : 2;
  for (const x of w) {
    if (shown.length >= max || !PLAIN_WORD.test(x) || (shown.length && x.startsWith('-'))) break;
    shown.push(x);
  }
  return shown.join(' ').slice(0, 60) || 'a command';
}

// A skip looks the same as a hook that is not installed, so the first skip of a
// session, caused only by a missing allow rule, says so. A rule is suggested for
// a wrapped executor only: advising `Bash(rm:*)` or `Bash(python:*)` would
// approve that program everywhere. A command an ask or deny rule matches is the
// user's own choice: no message.
function skipHint(pipelines, rules, event, hint) {
  const id = event.session_id;
  if (!hint || !id || blockedByRules(pipelines, rules) || hint.seen(id)) return null;
  const missing = unallowedStages(pipelines, rules);
  if (!missing.length) return null;
  if (hint.mark(id) === false) return null;
  const exec = missing.find((m) => m.executor);
  let text;
  if (exec) {
    const rule = suggestRule(exec.stage);
    text = `\`${programText(exec.stage)}\` was not wrapped, because no Bash allow rule covers it. ${
      rule ? `Add ${rule} to permissions.allow in your Claude Code settings.` : 'Add an allow rule that matches the command as written.'
    }`;
  } else {
    text = `the command was not wrapped, because no Bash allow rule covers \`${programText(missing[0].stage)}\`, a part of it. Wrapping needs an allow rule for every part.`;
  }
  return { systemMessage: `run-tool: ${text} Shown once per session.` };
}

/**
 * @param event  the PreToolUse hook input
 * @param opts   { runPath, env, rules, hint }  rules: { allow, ask, deny } or a loader;
 *               hint: { seen(sessionId), mark(sessionId) -> false when it could not record it }, to say
 *               once per session why a command was left unwrapped (without it the hook never says anything then)
 */
export function decide(event, opts = {}) {
  const env = opts.env ?? process.env;
  const mode = (env.RUN_TOOL_HOOK || '').toLowerCase();
  if (mode === 'off' || event?.tool_name !== 'Bash') return null;
  const input = event.tool_input ?? {};
  if (input.run_in_background || typeof input.command !== 'string') return null;
  const pmode = event.permission_mode || 'default';
  if (NEVER_MODES.has(pmode)) return null;
  let extra = null;
  if (env.RUN_TOOL_HOOK_EXTRA) {
    try {
      extra = new RegExp(env.RUN_TOOL_HOOK_EXTRA);
    } catch {
      extra = null;
    }
  }
  const p = plan(input.command, extra);
  if (!p) return null;

  // Rules are read in every mode: once wrapped, a nested command is one quoted
  // argument that an ask or deny rule no longer matches, so the hook never
  // wraps what the command as written would be asked or denied for.
  const rules = typeof opts.rules === 'function' ? opts.rules(event) : opts.rules ?? loadRules({ cwd: event.cwd, env });
  let decision;
  if (mode === 'always' || BYPASS_MODES.has(pmode)) {
    if (blockedByRules(p, rules)) return null;
    decision = undefined;
  } else {
    if (!allowedByRules(p, rules)) return skipHint(p, rules, event, opts.hint);
    decision = 'allow';
  }

  const bashMs = bashTimeoutMs(input.timeout, env);
  const timeoutSec = Math.max(1, Math.floor(bashMs / 1000) - TIMEOUT_MARGIN_SEC);
  const runPath = opts.runPath ?? PACKAGED_RUN;
  const command = p
    // a pipeline's output is what the agent's own filter chose: --filtered shows it
    .map((x) => (x.wrap ? `node ${shq(runPath)} --explain-success${x.stages.length > 1 ? ' --filtered' : ''} --timeout ${timeoutSec} -- ${shq(x.text)}` : x.text) + (x.op ? ` ${x.op === '\n' ? ';' : x.op}` : ''))
    .join(' ');
  const out = { hookEventName: 'PreToolUse', updatedInput: { ...input, command } };
  if (decision) {
    out.permissionDecision = decision;
    out.permissionDecisionReason = 'run-tool: allowed by your Bash rules; output goes to a log';
  }
  return { hookSpecificOutput: out };
}
