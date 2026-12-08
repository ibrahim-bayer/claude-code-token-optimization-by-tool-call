# Claude Code token optimization: keep shell output out of the context window

**run-tool** cuts the tokens AI coding agents spend reading shell output. It is a zero-dependency Node.js command runner that ships as a **Claude Code hook**, an **MCP server** and a CLI.

- **Success:** a passing test, build, install, lint or `git push` returns one line instead of hundreds. That line still says what was skipped, retried or warned about. Migrations, deploys and publishes keep their whole output.
- **Failure:** a failing one returns a **deterministic error extract**: the failing tests, compiler errors and stack frames that matter, with `L<a>-L<b>` line references into the full log on disk. It uses no LLM summary, so there is no extra model call and no invented error text.

> Built by [IB Group](https://ibgroup.dev) while developing [LeanCart](https://leancart.global), and used there in day-to-day agent-driven development.

**Keywords:** Claude Code, Claude Code hooks, PreToolUse hook, MCP server, token optimization, context window, context engineering, AI coding agent, LLM cost reduction, test output summarizer, error extraction, jest, vitest, tsc, eslint, pytest, cargo, go test.

## Why

- **Tool output is paid for many times.** A coding agent re-reads its whole context on every API call. So 8,000 tokens of passing-lint output, printed once, is paid for again on each of the next dozens of calls.
- **How much it is:** in 14 days of real agent sessions on a large TypeScript monorepo (the LeanCart codebase), Bash output took about **27% of all input tokens**.
- **Executors are the target, reads are not.** Reads (`cat`, `grep`, `git diff`) are the agent's work and must stay untouched. Executors (tests, builds, installs, lint, typecheck, git writes) mostly need one fact: did it pass? When they fail, the agent needs the failure, not the 400 lines of logger noise around it.

## Quick start

Requires Node.js >= 20. There are no dependencies and nothing to build.

```bash
npm install -g claude-code-token-optimization-by-tool-call   # run-tool, run-tool-hook, run-tool-mcp on PATH
npm install claude-code-token-optimization-by-tool-call      # as a library (see Library)
```

Or from source: `git clone https://github.com/ibrahim-bayer/claude-code-token-optimization-by-tool-call.git && cd claude-code-token-optimization-by-tool-call && npm test`.

**Claude Code hook (recommended).** The hook rewrites the agent's own Bash calls, so you need no new tool and no prompt changes. Add this to `~/.claude/settings.json` or the project's `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "run-tool-hook" }] }
    ]
  }
}
```

**MCP server** (any MCP-capable agent):

```bash
claude mcp add run-tool -- run-tool-mcp
```

**CLI:**

```bash
run-tool -- npm test
```

## What the agent sees (illustrative)

```
$ npm test                     # passing, 400 lines of logger output
0 (exit 0; 42 passed, 3 skipped; 412 lines of output hidden by run-tool; log=/home/me/.cache/run-tool/logs/…-npm-test.log)

$ npx tsc --noEmit             # short failure: the whole output, nothing added
exit=2
src/shipping.ts(26,7): error TS2322: Type 'string' is not assignable to type 'number'.

$ npx jest                     # long failure: the failing tests, not the noise
exit=1 profile=jest-vitest lines=1243 log=/home/me/.cache/run-tool/logs/…-npx-jest.log
L212-L230:
  ● Cart › merging a guest cart sums the quantities of shared items
    - Expected  - 1
    + Received  + 1
…
```

## Measured results

The results are reported in full, including the parts that did not go our way.

**Live commands, output not piped** (a NestJS service, the way an agent runs them when it does not filter output itself):

| | Plain Bash | run-tool |
|---|---|---|
| 7 successful commands (install, build, tsc, eslint, jest, nest, node --test) | 17,791 tokens | 0 tokens |
| 7 failing commands | 16,935 tokens | 3,188 tokens (−81%) |

- **Long failures** shrink the most: eslint 8,571 → 361 tokens, jest 7,075 → 1,600.
- **Short failures** come back whole, at the same size as plain Bash.

**A/B test with real Claude Code sessions.** The task was "make CI green and commit" on a TypeScript project, run three times with the hook and three times without, using Sonnet 5.5. Every run solved the task, checked independently.

| | Input tokens per session | Turns | Bash output chars |
|---|---|---|---|
| without hook | 527k / 467k / 409k (mean 468k) | 10 | 32.4k |
| with hook | 390k / 385k / 377k (mean 384k) | 8 | 27.8k (−14%) |

- **The test is noisy.** A control arm whose hook wrapped nothing also came out 12% below the baseline. With 3 runs per arm, the session-level difference is within noise. The direct effect is the −14% in Bash output.
- **Modern agents already filter their own output** (`npm test 2>&1 | tail -80`). For those agents the savings are modest. For agents and projects that don't filter, the savings are large.
- **A bare `0` confuses an agent that did not ask for it.** It re-ran installs looking for the "missing" output, and one session needed 18 turns. That is why hook mode prints one explanatory line on success.

**Replay over 14 days of LeanCart agent sessions** (1,916 executor calls; this codebase's own tooling already compacts output):

- Turning successes into a single line saves **0.04%–1.45% of all input tokens**. The range depends on how often the agent later needs the hidden output.
- The failure extract kept **100% of the identifiers** the agent cited next for short failures, and **86%** for long ones. The misses are mostly CSS classes that coincide with the agent's own new code.

## Use it for / don't use it for

| Use it | Don't use it |
|---|---|
| commands where only pass/fail matters: tests, builds, installs, lint, typecheck, formatters, `git commit/push/fetch/rebase/worktree` | reading files or searching code (`cat`, `grep`, `sed`, `head`, `git diff/log/show`) |
| | commands that change state (migrations, deploys, publishes): what they did is the record, so you want all of it |
| | interactive or run-until-stopped commands (dev servers, watch modes, REPLs, `git rebase -i`): a one-line result says nothing there |
| | commands whose stdout is the data you need (`curl` GET bodies, `kubectl get`, `ls`, `jq`, `--help`, `--json` output, logs), even when they exit 0 |

## CLI

```
node bin/run.mjs [--raw] [--show-warning] [--explain-success] [--filtered] [--cwd DIR] [--timeout SEC] [--budget CHARS] [--large-output BYTES] -- <command string>
node bin/run.mjs [options] -- <program> <arg>...   # an argument list, each argument quoted
node bin/run.mjs --last          # print the path of the latest log
```

- The command runs as `bash -o pipefail -c <command>`, with stdout and stderr merged in arrival order.
- **One word after `--` is a shell string**, run as written: `run -- 'npm test 2>&1 | tail -5'`. **Several words are an argument list**, as your shell split them, and each is quoted again: `run -- printf '%s\n' 'a; b'` prints `a; b` and runs nothing else.
- The CLI exits with the command's exit code.
- **`--explain-success` and `--filtered` are what the hook passes.** A success then says what happened, or shows the output (see [Claude Code hook](#claude-code-hook)). Without them a success is `0`, or `0 (42 passed, 3 skipped; log=…)` when tests were skipped or retried, none passed, or there were warnings.
- **A migration, deploy or publish returns its whole output** (see [What it wraps](#what-it-wraps)), on success and on failure, up to 30,000 characters; above that the middle is cut and the log named.
- **`--raw` is the per-call opt-out.** It prints the whole cleaned output, as the log holds it, instead of `0` or the error extract. The log is still written and the exit code is the command's. Use it when you need the full output of this one call; the next call is summarised again. Without it an agent that needs the output tends to `cat` the log, which costs a second call.
- The default timeout is 600 s. On timeout:
  - The whole process group gets SIGTERM, then SIGKILL 5 s later.
  - The exit code is 124 and the header ends in ` timeout`.
- A command killed by a signal exits with 128 + signo.
- **Stopping run stops the command.** SIGINT, SIGTERM and SIGHUP (Ctrl-C, Esc in Claude Code, a closed terminal) go to the command's whole process group, the log is still written, and run exits with 128 + signo. A SIGKILL of run cannot be forwarded: the command then keeps running.

Success:

```
$ node bin/run.mjs -- npm test
0
$ node bin/run.mjs --show-warning -- npm run build
0
warnings: 7 (2 unique) log=/home/me/.cache/run-tool/logs/20261205T101500-4242-npm-run-build.log
L12: (node:4242) DeprecationWarning: punycode is deprecated
6× L40,L41,L77,…: src/a.ts:N:N warning Unexpected any @typescript-eslint/no-explicit-any
```

Failure (long output):

```
exit=1 profile=jest-vitest lines=412 log=/home/me/.cache/run-tool/logs/20261205T101533-4250-pnpm-test.log
L203-L221:
 FAIL  src/cart.test.ts > cart > applies discount
AssertionError: expected 90 to be 81
 ❯ src/cart.test.ts:42:19
...

L398-L412:
 Test Files  1 failed | 12 passed (13)
      Tests  1 failed | 140 passed (141)
```

To read more of the log, ask for a line range (`sed -n '180,230p' <log>`) rather than the whole file.

### Large output warning

When the cleaned output is bigger than 100 KB, the result gets one more line, on success and on failure:

```
$ node bin/run.mjs -- pnpm test
0
warning: large output: 412 KB, 8210 lines (over 100 KB; ~118k tokens to read whole). Read line ranges of the log, and consider a quieter command (e.g. --silent, a dot reporter). log=/home/me/.cache/run-tool/logs/…-pnpm-test.log
```

- **Why 100 KB:** a log that size costs ~30k tokens or more to read whole, and Claude Code's Bash tool keeps only ~30k chars of a result. The warning tells the reader to read ranges, and tells the user the command is noisy.
- **Where it goes:** on success, under the `0` line (with the log path, unless that line already names it). On failure, right under the header. On failure it counts toward the budget; with a very small budget it shortens to `warning: large output: 412 KB (~118k tokens)`, or is left out.
- **Threshold:** `--large-output BYTES`, the `RUN_TOOL_LARGE_OUTPUT_BYTES` env var, or the MCP argument `largeOutputBytes`. `0` turns it off. The exit code never changes.

## MCP server

`bin/mcp.mjs` is a stdio MCP server (JSON-RPC 2.0, one message per line, protocol `2025-06-18`), written by hand with no SDK. It exposes one tool, `run`:

| Argument | Type | Required | Default |
|---|---|---|---|
| `command` | string | yes | |
| `cwd` | string | no | |
| `raw` | boolean | no | `false` (whole cleaned output instead of the summary) |
| `showWarning` | boolean | no | `false` |
| `timeoutSec` | number | no | `600` |
| `largeOutputBytes` | number | no | `100000` (`0` = off) |

It returns `{content:[{type:"text", text}], isError: exit !== 0}`. A `notifications/cancelled` for a running call stops its command's process group and the call gets no reply. SIGINT, SIGTERM or SIGHUP to the server stops every running command; when stdin closes, running commands finish first.

> **The `run` tool is a shell with no rules of its own.** Claude Code's `Bash(…)` allow, ask and deny rules do not apply to an MCP tool: approving `mcp__run-tool__run` with "always allow" lets the agent run any command through it without a prompt. Allow it only where you would allow every Bash command, or keep it on ask.

Registration example (documentation only; nothing in this repo changes your config):

```json
{
  "mcpServers": {
    "run-tool": {
      "command": "node",
      "args": ["/absolute/path/to/run-tool/bin/mcp.mjs"],
      "env": { "RUN_TOOL_LOG_DIR": "/absolute/path/to/logs" }
    }
  }
}
```

With Claude Code: `claude mcp add run-tool -- node /absolute/path/to/run-tool/bin/mcp.mjs`.

## Claude Code hook

`bin/hook.mjs` is a `PreToolUse` hook. It rewrites the agent's own Bash calls, so the agent needs no new tool and no instructions.

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "node /path/to/run-tool/bin/hook.mjs" }] }
    ]
  }
}
```

### What it wraps

- **Pipelines are wrapped one at a time.** In `cd app && npm ci && npm test 2>&1 | tail -40; git log -1`, only `npm ci` and `npm test 2>&1 | tail -40` go through run. The `cd` and the `git log` stay in the outer shell.
- **A wrapped pipeline:** it starts with an executor (test runner, build, install, lint, typecheck, formatter, git write, docker build, …), and every later stage is a filter that reads its input to the end (`tail`, `grep`, `wc`, …). Under run's pipefail, the executor's exit code decides the result. A filter that can stop early (`head`, `grep -q`, `grep -m`, `grep -l`, `sed …q`, `awk …exit`) leaves the pipeline unwrapped: the executor would then die of SIGPIPE, and pipefail would report a pass as exit 141.
- **Never wrapped:** reads (`cat`, `grep`, `git diff`, `git log`, `git status`, and the listing forms `git stash list|show`, `git worktree list`, `git submodule status`, `git tag`, `git tag -l`), unknown programs (`node script.js`, `curl`), and `run_in_background`.
- **What counts as an executor** is narrower than "a build tool was named", because a script or target can just as well print data or serve forever:
  - a runner of another program (`npx`, `pnpm exec`, `pnpm dlx`, `bunx`, `uv run`, `poetry run`, `bundle exec`) counts as what it runs: `npx tsc` is wrapped, `npx tsx script.ts` is not;
  - a package-manager script (`npm run x`, `pnpm x`) or a task-runner target (`make`, `gradle`, `mvn`, `nx`, `turbo`, `lerna`, `bazel`, `rake`, `sbt`) is wrapped when its name contains a work word: `test`, `build`, `lint`, `typecheck`, `check`, `format`, `compile`, `install`, `ci`, `e2e`, `generate`, … (`test:unit`, `check-types`, `build:libs`, `ktlintCheck`). `pnpm dev`, `npm start`, `pnpm db:dump`, `make print-vars`, `gradle dependencies` and `mvn dependency:tree` are not. A task runner with no target runs its default one and is wrapped;
  - tools with a server, watch or data mode are wrapped only for their work: `next build` but not `next dev`, `vite build` but not `vite`, `prettier --check|--write` but not `prettier file`, `go mod tidy` but not `go mod graph`, `uv pip install` but not `uv pip list`. Any `--watch` (and `tsc -w`) leaves the command alone;
  - `RUN_TOOL_HOOK_EXTRA` still marks anything else as an executor.
- **Never wrapped either: commands that change state** outside the working copy. What a migration or a deploy did is the record, so they run as written:
  - scripts, targets and script files named for it: `migrate`, `migration`, `deploy`, `release`, `publish`, `seed`, `rollback`, `provision`, `db:push`, `db:reset` (`pnpm run db:migrate`, `make deploy`, `./deploy.sh`, `node scripts/deploy.mjs`, `manage.py migrate`). A name that also says `test`, `lint`, `check`, `build`, `generate`, … is not one (`test:migrations`, `assembleRelease`);
  - tools: `npm|pnpm|yarn|cargo|poetry publish`, `prisma migrate deploy|dev|reset`, TypeORM, Knex, Sequelize, Rails, Alembic, Flyway and Liquibase migrations, `kubectl apply|delete|…`, `helm install|upgrade|…`, `terraform apply|destroy`, `ansible-playbook`, `docker push`, `docker buildx … --push`, deploy CLIs such as `vercel` and `wrangler`;
  - not counted: installs, builds, formatters, git writes and `docker compose up -d`.

  A script that deploys under a plain name (`"ci": "… && deploy"`) cannot be told from a normal one.
- **Never wrapped either: output that is the record you asked for**, even from an executor, because exit 0 still carries the payload:
  - help and version: `--help`, `-h`, `--version`, or a `help` subcommand or target (`make help`, `go help test`);
  - machine-readable output: `--json`, `-json` (`go test -json`), `--format json`, `-f json`, `--reporter=json`, `--message-format=json` and the like;
  - logs: a `log`/`logs` subcommand, script or target among the leading words (`pnpm logs`, `npm run logs`, `pnpm dev:logs`, `docker compose logs`);
  - dry runs: `--dry-run` anywhere, `-n` of `git add|rm|mv|push`, `git worktree prune`, `make` and `ninja`;
  - reports: `--coverage`, `--cov` (not `--coverage=false`), `git apply --stat|--numstat|--summary`, `tsc --diagnostics|--extendedDiagnostics|--traceResolution`.
- **Never wrapped either: interactive and run-until-stopped forms**, even from an executor, because nothing is finished when the call returns:
  - watch modes: `--watch`, `--watchAll` (not `--watch=false`), `tsc -w`, `gradle --continuous` / `-t`, and a script or target whose name says `watch` or `serve` (`npm run test:watch`, `make test-watch`). A script that watches under a plain name (`"test": "jest --watch"`) cannot be told from a normal one;
  - interactive modes: `--interactive`, `--ui` (`playwright test --ui`, `vitest --ui`), `playwright test --debug`, `--pdb`, `--inspect`, `--inspect-brk`, `git rebase -i`, `git add -i|-p`, `git checkout|restore|reset|stash|commit -p`, `pnpm update -i`;
  - `docker compose up` without `-d`, `--detach`, `--wait` or `--abort-on-container-exit`, which stays attached until stopped;
  - servers and REPLs (`next dev`, `vite`, `node`, `python`) were never executors.
- **Opt out for one call: `RUN_TOOL_RAW=1`.** An agent that needs the whole output of a command writes `RUN_TOOL_RAW=1 pnpm test` (or `env RUN_TOOL_RAW=1 …`, or the assignment in front of any stage). The hook then leaves the whole command alone, so it runs as written and prints everything. Only a leading assignment with the value `1`, `true` or `yes` counts. The same switch exists on the CLI (`--raw`) and in the MCP tool (`raw`).
- **The whole command is left alone** when it has:
  - a `&`;
  - a heredoc;
  - control flow (`for`, `if`, subshells);
  - shell state (`X=…;`, `export`, `source`);
  - a comment (`#` at the start of a word);
  - command or process substitution: `$(…)`, backticks, `<(…)`, `>(…)`, also inside double quotes;
  - a redirect other than `2>&1` (`> file`, `>> file`, `&> file`, `< file`);
  - ANSI-C quoting (`$'…'`, `$"…"`).

  A wrapped pipeline runs in a new bash and could not see shell state. The rest is refused because a wrapped pipeline becomes one quoted argument of run: a comment would swallow its closing quote and let the rest of the line run unwrapped, and a permission rule can no longer see what is nested inside it. A command the hook leaves alone runs exactly as written and goes through Claude Code's normal permission check.
- **Output on success:** the hook passes `--explain-success`, so a success prints one line: `0 (exit 0; 42 passed, 3 skipped, 1 retried, 2 warnings; N lines of output hidden by run-tool; log=…)`, with only the counts that apply. Counts come from the runner's own summary (Jest, Vitest, Playwright, `node --test`, pytest, Mocha, cargo, RSpec, `go test -v`). A retry is counted only when the output says so (Playwright's `flaky`, pytest's `rerun`, Vitest's verbose `(retry xN)`): Jest and Vitest's default reporter print nothing about a retry that passed. With a bare `0`, an agent that never asked for run took the `0` as the command's own output. It went looking for the real output: it re-ran installs and inspected the package-manager binary. Some output is still shown:
  - up to 300 characters: it is shown as it is (the new commit, where HEAD is now);
  - a pipeline (the hook adds `--filtered`): the agent's own filter chose this output, so it is shown as it is up to the budget (6000 characters), and hidden above that;
  - `git commit`, `rebase`, `merge`, `cherry-pick`, `revert`, `pull`, `am`: the new commit and any commit that was dropped or skipped are kept under the line;
  - `git push`: the server's `remote:` lines are kept under the line;
  - `prettier --write` called by name: the files it wrote are named under the line (at most 20). This relies on Prettier marking the others `(unchanged)`, as 3.7 does.
- **Timeout:** the Bash tool's `timeout` becomes `--timeout` minus 5 s. Without one, the hook uses `BASH_DEFAULT_TIMEOUT_MS` (else 120 s), and caps a given `timeout` at `BASH_MAX_TIMEOUT_MS` (else 600 s), as the Bash tool does. run kills its process group before the Bash tool gives up. When one command has several wrapped pipelines, each gets that limit on its own. So a long first pipeline can still leave the Bash tool's limit to cut off a later one.

### Permissions

Claude Code checks permissions against the **rewritten** command (`node …/run.mjs -- '…'`), so your `Bash(npm test:*)` rules no longer match it. The hook therefore works like this:

| Mode | What the hook does |
|---|---|
| `bypassPermissions` | wraps unless an `ask` or `deny` rule matches a stage, and returns no permission decision |
| `plan` | does nothing |
| any other mode | wraps only when your settings files allow every stage of the whole command and no `ask` or `deny` rule matches any stage; it then returns `allow`, otherwise it leaves the command alone |

- **Stages that need no rule:** `cd`, and these filters after a wrapped executor when they read only its output: `head`, `tail`, `grep`, `egrep`, `fgrep`, `wc`, `cut`, `tr`, `uniq`, `column`, `nl`, `sort`. A file operand (`tail /etc/passwd`, `grep x file`), a flag that reads a file or a directory (`grep -f`, `grep -r`, `wc --files0-from`) or writes one (`sort -o`, `sort -T`) makes the stage need its own rule. So does a stage that can write a file or run a program (`awk`, `sed`, `find`, `tee`, `xargs`, …), like any other command.
- **Why `ask` and `deny` count in every mode:** once a command is wrapped, the original is one quoted argument of `node …/run.mjs`, and a rule such as `Bash(rm:*)` no longer matches what is nested in it. So the hook does not wrap a command that a rule would ask or deny as written. It tests each stage in several forms: as written, with extra spaces collapsed, without a trailing `2>&1`, and without env assignments and wrappers (`env`, `time`, `nice`, `command`, `nohup`, `stdbuf`, `timeout N`, `git -C dir`, `pnpm --filter x`). A rule `Bash(git push:*)` therefore also keeps `git  push`, `GIT_TRACE=1 git push` and `timeout 60 git push` unwrapped. Matching more forms can only leave a command unwrapped, never wrap one.
- **What the hook reads:** the managed settings (`/etc/claude-code/` on Linux, `/Library/Application Support/ClaudeCode/` on macOS), the user settings, and the project's `settings.json` and `settings.local.json`. Rules given only on the command line (`--allowedTools`, `--disallowedTools`) are invisible to it: with them, keep the hook off or use settings files.
- **Switches:**
  - `RUN_TOOL_HOOK=off` disables the hook.
  - `RUN_TOOL_HOOK=always` wraps without a permission decision. Use it only where your permission setup already allows the rewritten command.
  - `RUN_TOOL_HOOK_EXTRA=<regex>` marks more commands as executors, e.g. `^\./scripts/ci\.sh`.

## Library

Other tools import the same pieces instead of keeping their own ANSI regex or tail logic:

```js
import { clean, tailLines, headLines, extract, largeOutput, run } from 'claude-code-token-optimization-by-tool-call';

const text = clean(rawCiLog);                 // ANSI, CI markers, \r redraws, control chars
const last120 = tailLines(text, 120);         // the last 120 lines
const shown = headLines(lines, 60, (k) => `… ${k} more lines in the log`);
const big = largeOutput(text);                // null, or { bytes, lines, tokens, threshold }
const summary = extract(text, { exitCode: 1, logPath });
```

| Export | What it does |
|---|---|
| `clean(text)` | strip ANSI and CI markers, resolve `\r`, drop control chars; lines stay 1:1 |
| `stripAnsi`, `stripCiMarkers`, `resolveCR`, `toLines`, `cutLine` | the steps of `clean`, and line splitting |
| `tailLines(textOrLines, n)` | the last `n` lines |
| `headLines(lines, max, more?)` | at most `max` lines, the last one saying how many were left out |
| `extract(text, opts)` | the run result text (`0`, or the failure extract) |
| `outputSize(text)`, `largeOutput(text, threshold?)`, `largeOutputLine`, `largeOutputThreshold(env)` | the large-output check |
| `run(command, opts)` | spawn, time out, write the cleaned log; returns `{ exitCode, timedOut, aborted, logPath, text, lines }`. `opts.abortSignal` (an `AbortSignal`) stops the process group; the library installs no signal handlers of its own |
| `VERSION` | the package version |
| `hookDecision(event, opts)` | the hook's decision, for a host with its own hook runner |

## Logs

- **Location:** `$RUN_TOOL_LOG_DIR`, or `~/.cache/run-tool/logs/` when that is unset.
- **File name:** `<YYYYMMDDTHHMMSS>-<pid>-<slug>.log`, where the slug comes from the first 40 chars of the command.
- **`last`:** a file in the same directory that holds the latest log path.
- **Contents:** the *cleaned* output. ANSI escapes and GitLab CI `section_start`/`section_end` markers are stripped, and `\r` progress redraws are resolved. Lines are never collapsed or cut, so line N of the file is exactly what the extract calls `L<N>`.
- **Cap:** when the cleaned output exceeds 20 MB, the log keeps the first 2 MB and the last 18 MB, with one marker line in between: `[run-tool: log capped, N lines (B bytes) omitted here; line numbers below are shifted]`.
  - **Line numbers after the marker shift:** `L<N>` still matches line N of the *file*, but no longer matches the command's original line N.
  - The extract is computed from the capped text, so its references stay consistent with the file.
- **Private, not masked.** Logs hold the full output, tokens and passwords included: run-tool masks nothing. A log directory run-tool creates is `0700`; logs and `last` are `0600`. A directory that already exists keeps its own mode.
- **Retention**, on every run, only for files run-tool wrote (names matching the pattern above; other files in the directory are never touched):
  1. Delete logs older than 7 days.
  2. Then delete the oldest logs until they total at most 200 MB.
  3. Delete the raw temporary files (`.raw-<pid>-…`) of runs whose process is gone.
- **Disk use while a command runs** is not capped: the raw output goes to a temporary file and the 20 MB cap applies when the command ends.

## Output format

The header is always the first line on failure:

```
exit=<code> profile=<parser|generic|short> lines=<total log lines> log=<path>[ timeout]
```

A short failure (whole output returned) has the header `exit=<code>[ timeout]` only: the log path would add ~100 chars to most failures and tell the reader nothing new. A long failure keeps the absolute log path, since file-read tools do not expand `~`.

- **Short body:** 60 lines or fewer and within the budget. The text comes back whole, with consecutive duplicates collapsed to `line (×N)`.
- **Long body:** `L<a>-L<b>:` blocks in log order, separated by blank lines. The budget is 6000 chars by default; the header does not count toward it. The body is filled in this order:
  1. **The tail:** the last 15 non-empty lines, at most 1500 chars. It is always included.
  2. **Parser blocks** from the winning parser, ordered by priority (summary lines and final tracebacks rank higher), then earliest first. When another parser wins, npm/pnpm blocks are added next.
  3. **Generic error-regex hits** that are not already covered.
  4. **Context fill** (an extension; see below).
  5. If anything was dropped: `… +K more blocks (L…, L…) — see log`.

Shaping inside the blocks:

- A message repeated across blocks is shown once as `(×N, also L…)`.
- Stack traces keep at most 3 project frames; the rest become `(+N frames)`.
- Runs of git `hint:` lines fold to 2.
- Lines over 400 chars are cut to `…(+N chars)`.

## Parsers

Each parser in `src/parsers/` exports `{name, detect(lines), blocks(lines)}`. The one with the highest `detect` score of at least 0.5 wins.

- Detection reads the output only.
- The command matters only as a tie-break between scores within 0.05 of each other, through each parser's `hint` regex.

The parsers are tap, jest-vitest, playwright, tsc, eslint, nextjs-build, python, go, rust, npm-pnpm, docker, git, prettier and generic.

## Design decisions beyond the spec

- **Context fill.** If budget remains after the parser and generic blocks, two more steps run:
  1. Add the head of the output: the first 10 non-empty lines, at most 1000 chars.
  2. Add whole gaps between the selected blocks, smallest first.

  Context never includes warning lines, or lines the winning parser marks as noise, such as eslint warning rows or git hints. On the dev corpus this step lifts long-bucket recall from 0.86 to 0.96, because agents often cite identifiers from lines near an error that no rule marks as one.
- **Light normalisation for cross-block dedupe.** Only volatile numbers are masked: hex ids, timestamps, `line:col`, durations, and decimals of 3+ digits. Messages that differ by a count or an index stay distinct.
- **Tail lines are pinned.** Cross-block dedupe never removes a tail line, so the summary is always visible.
- **Long-line cut only when rendering.** The log keeps full lines, so that `L` references and `sed -n` reads return the real text.
- **Frame folding without project frames.** When a trace has no project frames, its first frame is kept so the throw site stays visible.
- **The `prettier` parser** is extra: `[warn] file` lists and `[error]` blocks are common, and generic handles them poorly.
- **Library frames** follow the spec's list, plus `<frozen …>` and `/usr/lib/python`.
  - `node:child_process` and similar `node:` modules outside `node:internal` count as project frames.

## Development

```
node --test test/*.test.mjs  # unit, fixture, exec, mcp and cli tests
node scripts/replay.mjs    # recall/budget metrics over fixtures/corpus-dev.jsonl (gitignored)
node scripts/replay.mjs --show <id>   # print one record's extract
```

The test fixtures in `test/fixtures/` are synthetic. A line `@@NOISE n template@@` expands to n generated lines (see `test/helpers.mjs`).

## Changes in 0.4.7

- **Warnings from `node --test` are counted.** Its TAP reporter, the default on Node 20 when output is piped, writes a test file's stderr as `# (node:1) DeprecationWarning: …`, which 0.4.6 did not recognise. The `dot` reporter drops these lines, so there is nothing to count there.

## Changes in 0.4.6

From reader feedback and a replay of 100 real Bash calls. A green line now carries more: the 70 successful results grew from 17,330 to 18,678 characters (133,683 unfiltered). The 30 failed results are unchanged.

- **Skipped, retried and warned-about work is on the success line**: `0 (exit 0; 42 passed, 3 skipped, 1 retried; N lines … log=…)`. A run in which a name filter matched nothing says `0 passed`. The CLI and MCP bare form stays `0` only when there is nothing of this kind to say. Jest and Vitest's default reporter do not print a retry that passed, so it cannot be counted there.
- **Migrations, deploys and publishes keep their full output.** The hook no longer wraps them, and the CLI and MCP return the whole output (up to 30,000 characters).
- **A git write says what it did.** `commit`, `rebase`, `merge`, `cherry-pick`, `revert`, `pull` and `am` keep the new commit and any dropped or skipped one. Before, a rebase could drop a commit behind a success line.

## Changes in 0.4.5

Found by replaying 100 real Bash calls of an agent. The first two changes show more than 0.4.4 did: on the 62 replayed results, 16 successes are hidden instead of 30, and the results are 17,082 characters instead of 15,716 (131,128 unfiltered).

- **A pipeline's output is shown.** `npm test | grep -E "^# (tests|fail)"` and `… | tail -40` succeeded as one hidden line, although the agent had already chosen what to read. The hook now passes `--filtered`, and such a success is shown as it is up to the budget.
- **A small success is shown.** Up to 300 characters, so a commit keeps its hash and a checkout says where HEAD is.
- **`prettier --write` names the files it wrote**, instead of only counting hidden lines.
- **Options after `run` are not the script name.** `pnpm run --silent build:libs` and `npm run -s lint` were never wrapped.
- **Dry runs and reports are left alone:** `git add -n`, `git push --dry-run`, `make -n`, `git apply --stat`, `jest --coverage`, `tsc --extendedDiagnostics` and the like.
- **Upgrading a custom host:** if you pass your own `runPath` to `hookDecision`, that `run.mjs` must be 0.4.5 or later: an older one does not know `--filtered` and would run it as the command.

## Changes in 0.4.4

- **A boxed warning shows its message.** With `showWarning`, pnpm's `╭ Warning ───╮` box was reported as its top border alone, so the text inside (`Ignored build scripts: …`) was lost. A closed box with a warning title is now one warning line: the title, then the message.
- **`hookDecision` works without `runPath`.** A library host that passed none got a `TypeError`. It now defaults to the package's own `bin/run.mjs`.

## Changes in 0.4.3

- **Playwright output is recognised without named projects.** The `line` and `dot` reporters fell back to the generic profile when the config had no project names, or a name with a space (`Mobile Safari`). A failure is now recognised by its `file:line:col ›` location, with or without `[project] ›` in front.

## Changes in 0.4.2

Found by measuring the 0.4.1 hook on real commands (be repo jest, tsc, eslint, prettier, git):

- **A tool called by path is the tool it names.** `node_modules/.bin/jest`, `../../node_modules/.bin/tsc` and `/usr/bin/make test` were never wrapped, because only bare names matched. `./scripts/ci.sh` and other unknown scripts stay unwrapped.
- **Small successes are shown as they are** (hook mode). Output no longer than the explanation line itself (`Checking formatting… All matched files use Prettier code style!`) is returned whole instead of `0 (exit 0; N lines … log=…)`. A silent success is still `0 (exit 0, no output)`, and the CLI and MCP bare form stays `0`.
- **jest and vitest: passing tests are noise.** On a failing run the context fill no longer brings back `✓` lines and `PASS file` lines (a 31-test failure came back larger than the raw output: 382 against 321 tokens, now 263).
- **Log file names use the first 24 characters of the command** (was 40), which shortens the `log=` path in every result.

## Changes in 0.4.1

Edge cases found by running the 0.4.0 classifier over commands whose output is the answer:

- **A successful `git push` keeps the server's `remote:` lines** (at most 8, deduplicated), under the `0` line. They carry the merge request or pull request link, which a push prints once and nowhere else. Other commands are unchanged.
- **Output that is the answer is not wrapped:** `docker build -q` (the image id), `git stash create` (the commit it made) and single-dash `-json` (`go test -json`).
- **A `watch` or `serve` script or target is not wrapped** (`npm run test:watch`, `pnpm test:watch`, `make test-watch`), and `--watch=false` / `--watchAll=false` no longer count as watch mode, so those runs are summarised again.
- **Not fixed:** a pass that tested nothing (`--passWithNoTests`) still shows as `0 (…lines hidden…)`; the line count is the only hint.

## Changes in 0.4.0

- **Opt-out for one call.** `--raw` (CLI), `raw` (MCP) and a leading `RUN_TOOL_RAW=1` (hook) return or run the command with its whole output (§ Claude Code hook). It does not claim to remove the agent's `cat` of a log: whether it does depends on the session, and the aim is only that the agent has an honest way to ask for the output.
- **Interactive and run-until-stopped commands are never wrapped:** `--ui`, `--debug`, `--pdb`, `--inspect`, `--continuous`, `git rebase -i`, `git add -p`, `pnpm update -i`, and `docker compose up` without `-d` (§ What it wraps). Watch modes, dev servers and REPLs were already left alone.

## Changes in 0.3.1 (review of 0.3.0)

- **A multi-line command no longer breaks.** A blank line, or a line break after `&&`, `||`, `|` or `;`, rewrote to `a && ; b`, a bash syntax error, so the command did not run at all.
- **`ask` and `deny` rules match more forms of a stage**: extra spaces, env assignments and wrappers no longer let a denied command through as a wrapped one (§ Permissions).
- **The timeout follows `BASH_DEFAULT_TIMEOUT_MS` and `BASH_MAX_TIMEOUT_MS`.** A raised Bash default used to be cut to 115 s.
- **`| head`, `| grep -q` and other early-exit filters leave the pipeline unwrapped.** Under pipefail a passing `npm test | head -50` reported exit 141.
- **A filter with a file operand needs its own rule.** `npm test | tail /etc/passwd` used to pass on the `npm` rule alone.
- **Data scripts, servers and watch modes are no longer wrapped.** `npx tsx script.ts`, `pnpm db:dump`, `make print-vars`, `go mod graph`, `next dev` and `tsc --watch` used to be hidden behind the success line; only pass/fail work is wrapped now (§ What it wraps).
- **Help, version, JSON and log output is never wrapped** (§ What it wraps), nor the listing forms of git write commands (`git stash list`, `git worktree list`, `git tag -l`): there the stdout is the answer, not noise.

## Changes in 0.3.0 (security review of 0.2.0)

- **The hook rewrites fewer commands.** Comments, command and process substitution, redirects other than `2>&1` and ANSI-C quoting leave the command alone in every mode (§ What it wraps). Before, `npm test # note; rm -rf x` became a wrapped `npm test` followed by an unwrapped `rm`.
- **`ask` and `deny` rules apply in every mode**, `bypassPermissions` and `RUN_TOOL_HOOK=always` included, and only read-only filters follow a wrapped executor without a rule (§ Permissions). Before, `| awk 'BEGIN{system(…)}'`, `| tee file` and `| sort -o file` passed as filters.
- **Stopping run stops the command** (CLI signals, MCP cancellation); before, the command kept running in its own process group.
- **Retention deletes only run-tool's own files**, and now also the raw files of dead runs. Before, any `*.log` older than 7 days in `RUN_TOOL_LOG_DIR` went.
- **Logs are private** (`0700` directory, `0600` files).
- **The CLI quotes an argument list.** `run -- printf '%s\n' 'a; b'` used to run `b`.
- The MCP server reports the package version; `package.json` declares `"os": ["linux", "darwin"]` (the code needs bash and POSIX process groups).

## Changes after independent review

Found by testing on a held-out transcript half and live commands, not by the builder's own tests:

- **Markup dumps fold.** Testing Library `<body>` dumps (8+ markup lines) collapse to their first 2 lines plus `(+N lines of markup, La-Lb; rendered: "text" #testid …)`. The tags and classes are dropped; rendered text nodes and `data-testid` values are kept, because that is what a reader uses from a dump.
- **eslint context fill.** Warning-only files no longer come back through the context fill: they used to fill a 6000-char budget with 120 file headers. eslint rows have their column padding squeezed. Code frames keep their spacing, so carets still point at the right column.
- **`showWarning` on failure.** It now also applies on failure. The warnings section takes up to 25% of the budget.
- **Binary output.** Output containing a NUL byte, or with more than 10% U+FFFD, renders as `[binary output: N chars, not shown; see log]`.
- **Missing `--cwd`.** It reports `cwd does not exist: <dir>` instead of `spawn bash ENOENT`.

## About

run-tool was built by **[IB Group](https://ibgroup.dev)**, the team behind **[LeanCart](https://leancart.global)**.

- **LeanCart:** a multi-tenant e-commerce SaaS platform built for zero-developer store management.
- **How LeanCart is developed:** largely with AI coding agents. That workflow made token cost and context-window size a daily engineering concern, and this tool came out of it.
- **How it was built:** the tool itself was built by a coding agent from [SPEC.md](SPEC.md). It was then reviewed, measured on held-out agent sessions and hardened by hand.

Want to build a product with AI-assisted engineering, or to run an e-commerce store without a developer team? Visit [ibgroup.dev](https://ibgroup.dev) and [leancart.global](https://leancart.global).

## License

[MIT](LICENSE) © ibrahim-bayer
