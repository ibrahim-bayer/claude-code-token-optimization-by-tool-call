# Claude Code hook: what it wraps, permissions and switches

The short version is in the [README](../README.md#claude-code-hook). From a clone instead of a global install, use `node /path/to/clone/bin/hook.mjs` where this page says `run-tool-hook`.

`run-tool-hook` (`bin/hook.mjs`) is a `PreToolUse` hook. It rewrites the agent's own Bash calls, so the agent needs no new tool and no instructions.

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "run-tool-hook" }] }
    ]
  }
}
```

## What it wraps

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

## Permissions

Claude Code checks permissions against the **rewritten** command (`node …/run.mjs -- '…'`), so your `Bash(npm test:*)` rules no longer match it. The hook therefore works like this:

| Mode | What the hook does |
|---|---|
| `bypassPermissions` | wraps unless an `ask` or `deny` rule matches a stage, and returns no permission decision |
| `plan` | does nothing |
| any other mode | wraps only when your settings files allow every stage of the whole command and no `ask` or `deny` rule matches any stage; it then returns `allow`, otherwise it leaves the command alone |

- **Stages that need no rule:** `cd`, and these filters after a wrapped executor when they read only its output: `head`, `tail`, `grep`, `egrep`, `fgrep`, `wc`, `cut`, `tr`, `uniq`, `column`, `nl`, `sort`. A file operand (`tail /etc/passwd`, `grep x file`), a flag that reads a file or a directory (`grep -f`, `grep -r`, `wc --files0-from`) or writes one (`sort -o`, `sort -T`) makes the stage need its own rule. So does a stage that can write a file or run a program (`awk`, `sed`, `find`, `tee`, `xargs`, …), like any other command.
- **Why `ask` and `deny` count in every mode:** once a command is wrapped, the original is one quoted argument of `node …/run.mjs`, and a rule such as `Bash(rm:*)` no longer matches what is nested in it. So the hook does not wrap a command that a rule would ask or deny as written. It tests each stage in several forms: as written, with extra spaces collapsed, without a trailing `2>&1`, and without env assignments and wrappers (`env`, `time`, `nice`, `command`, `nohup`, `stdbuf`, `timeout N`, `git -C dir`, `pnpm --filter x`). A rule `Bash(git push:*)` therefore also keeps `git  push`, `GIT_TRACE=1 git push` and `timeout 60 git push` unwrapped. Matching more forms can only leave a command unwrapped, never wrap one.
- **What the hook reads:** the managed settings (`/etc/claude-code/` on Linux, `/Library/Application Support/ClaudeCode/` on macOS), the user settings, and the project's `settings.json` and `settings.local.json`. Rules given only on the command line (`--allowedTools`, `--disallowedTools`) are invisible to it: with them, keep the hook off or use settings files.
- **A skip says why, once per session.** When an executor is left unwrapped only because no allow rule covers it, the hook prints one `systemMessage` for the session. For a wrapped executor it names the rule to add (`Bash(npm test:*)`) when that rule matches the command as written; for any other part of the command (`rm`, `curl`, `python`) it says only that a part has no allow rule, and suggests nothing, since such a rule would approve that program everywhere. The message shows the program, never arguments. The last 20 session ids are kept in `<log dir>/.hint-session`, one per line. A command that an `ask` or `deny` rule matches stays silent; so does a hook that cannot write that file: that is your own choice. A library host gets no message unless it passes `hint: { seen(sessionId), mark(sessionId) }` to `hookDecision`.
- **Switches:**
  - `RUN_TOOL_HOOK=off` disables the hook.
  - `RUN_TOOL_HOOK=always` wraps without a permission decision. Use it only where your permission setup already allows the rewritten command.
  - `RUN_TOOL_HOOK_EXTRA=<regex>` marks more commands as executors, e.g. `^\./scripts/ci\.sh`.
