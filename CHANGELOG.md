# Changelog

## 0.5.0

- **Commands:** `run-tool`, `run-tool-hook` and `run-tool-mcp` are the names used throughout the docs. The npm package keeps its name, `claude-code-token-optimization-by-tool-call`; a shorter package name is deferred.
- **A skipped executor says why, once per session.** In the default permission mode the hook wraps only what an allow rule covers; otherwise it printed nothing, which looked like a hook that is not installed. It now prints a one-line message once per session. For a wrapped executor it names the rule to add (`Bash(npm test:*)`), when that rule matches the command as written; for any other stage it only says that a part of the command has no allow rule, because advising `Bash(rm:*)` would approve that program everywhere. It shows the program name, never arguments or env values. A command an `ask` or `deny` rule matches stays silent: that is the user's own choice. `hookDecision` stays silent unless the host passes `hint: { seen(sessionId), mark(sessionId) }` (`mark` returns `false` when it cannot record, which means no message).
- **README:** a real before/after (`examples/noisy-test`), the permission, MCP and platform notes in the Quick start (Linux or macOS with bash; Windows: use WSL), command names instead of file paths, and the reference moved to `docs/`.

## 0.4.7

- **Warnings from `node --test` are counted.** Its TAP reporter, the default on Node 20 when output is piped, writes a test file's stderr as `# (node:1) DeprecationWarning: …`, which 0.4.6 did not recognise. The `dot` reporter drops these lines, so there is nothing to count there.

## 0.4.6

From reader feedback and a replay of 100 real Bash calls. A green line now carries more: the 70 successful results grew from 17,330 to 18,678 characters (133,683 unfiltered). The 30 failed results are unchanged.

- **Skipped, retried and warned-about work is on the success line**: `0 (exit 0; 42 passed, 3 skipped, 1 retried; N lines … log=…)`. A run in which a name filter matched nothing says `0 passed`. The CLI and MCP bare form stays `0` only when there is nothing of this kind to say. Jest and Vitest's default reporter do not print a retry that passed, so it cannot be counted there.
- **Migrations, deploys and publishes keep their full output.** The hook no longer wraps them, and the CLI and MCP return the whole output (up to 30,000 characters).
- **A git write says what it did.** `commit`, `rebase`, `merge`, `cherry-pick`, `revert`, `pull` and `am` keep the new commit and any dropped or skipped one. Before, a rebase could drop a commit behind a success line.

## 0.4.5

Found by replaying 100 real Bash calls of an agent. The first two changes show more than 0.4.4 did: on the 62 replayed results, 16 successes are hidden instead of 30, and the results are 17,082 characters instead of 15,716 (131,128 unfiltered).

- **A pipeline's output is shown.** `npm test | grep -E "^# (tests|fail)"` and `… | tail -40` succeeded as one hidden line, although the agent had already chosen what to read. The hook now passes `--filtered`, and such a success is shown as it is up to the budget.
- **A small success is shown.** Up to 300 characters, so a commit keeps its hash and a checkout says where HEAD is.
- **`prettier --write` names the files it wrote**, instead of only counting hidden lines.
- **Options after `run` are not the script name.** `pnpm run --silent build:libs` and `npm run -s lint` were never wrapped.
- **Dry runs and reports are left alone:** `git add -n`, `git push --dry-run`, `make -n`, `git apply --stat`, `jest --coverage`, `tsc --extendedDiagnostics` and the like.
- **Upgrading a custom host:** if you pass your own `runPath` to `hookDecision`, that `run.mjs` must be 0.4.5 or later: an older one does not know `--filtered` and would run it as the command.

## 0.4.4

- **A boxed warning shows its message.** With `showWarning`, pnpm's `╭ Warning ───╮` box was reported as its top border alone, so the text inside (`Ignored build scripts: …`) was lost. A closed box with a warning title is now one warning line: the title, then the message.
- **`hookDecision` works without `runPath`.** A library host that passed none got a `TypeError`. It now defaults to the package's own `bin/run.mjs`.

## 0.4.3

- **Playwright output is recognised without named projects.** The `line` and `dot` reporters fell back to the generic profile when the config had no project names, or a name with a space (`Mobile Safari`). A failure is now recognised by its `file:line:col ›` location, with or without `[project] ›` in front.

## 0.4.2

Found by measuring the 0.4.1 hook on real commands (be repo jest, tsc, eslint, prettier, git):

- **A tool called by path is the tool it names.** `node_modules/.bin/jest`, `../../node_modules/.bin/tsc` and `/usr/bin/make test` were never wrapped, because only bare names matched. `./scripts/ci.sh` and other unknown scripts stay unwrapped.
- **Small successes are shown as they are** (hook mode). Output no longer than the explanation line itself (`Checking formatting… All matched files use Prettier code style!`) is returned whole instead of `0 (exit 0; N lines … log=…)`. A silent success is still `0 (exit 0, no output)`, and the CLI and MCP bare form stays `0`.
- **jest and vitest: passing tests are noise.** On a failing run the context fill no longer brings back `✓` lines and `PASS file` lines (a 31-test failure came back larger than the raw output: 382 against 321 tokens, now 263).
- **Log file names use the first 24 characters of the command** (was 40), which shortens the `log=` path in every result.

## 0.4.1

Edge cases found by running the 0.4.0 classifier over commands whose output is the answer:

- **A successful `git push` keeps the server's `remote:` lines** (at most 8, deduplicated), under the `0` line. They carry the merge request or pull request link, which a push prints once and nowhere else. Other commands are unchanged.
- **Output that is the answer is not wrapped:** `docker build -q` (the image id), `git stash create` (the commit it made) and single-dash `-json` (`go test -json`).
- **A `watch` or `serve` script or target is not wrapped** (`npm run test:watch`, `pnpm test:watch`, `make test-watch`), and `--watch=false` / `--watchAll=false` no longer count as watch mode, so those runs are summarised again.
- **Not fixed:** a pass that tested nothing (`--passWithNoTests`) still shows as `0 (…lines hidden…)`; the line count is the only hint.

## 0.4.0

- **Opt-out for one call.** `--raw` (CLI), `raw` (MCP) and a leading `RUN_TOOL_RAW=1` (hook) return or run the command with its whole output (docs/hook.md). It does not claim to remove the agent's `cat` of a log: whether it does depends on the session, and the aim is only that the agent has an honest way to ask for the output.
- **Interactive and run-until-stopped commands are never wrapped:** `--ui`, `--debug`, `--pdb`, `--inspect`, `--continuous`, `git rebase -i`, `git add -p`, `pnpm update -i`, and `docker compose up` without `-d` (docs/hook.md § What it wraps). Watch modes, dev servers and REPLs were already left alone.

## 0.3.1 (review of 0.3.0)

- **A multi-line command no longer breaks.** A blank line, or a line break after `&&`, `||`, `|` or `;`, rewrote to `a && ; b`, a bash syntax error, so the command did not run at all.
- **`ask` and `deny` rules match more forms of a stage**: extra spaces, env assignments and wrappers no longer let a denied command through as a wrapped one (docs/hook.md § Permissions).
- **The timeout follows `BASH_DEFAULT_TIMEOUT_MS` and `BASH_MAX_TIMEOUT_MS`.** A raised Bash default used to be cut to 115 s.
- **`| head`, `| grep -q` and other early-exit filters leave the pipeline unwrapped.** Under pipefail a passing `npm test | head -50` reported exit 141.
- **A filter with a file operand needs its own rule.** `npm test | tail /etc/passwd` used to pass on the `npm` rule alone.
- **Data scripts, servers and watch modes are no longer wrapped.** `npx tsx script.ts`, `pnpm db:dump`, `make print-vars`, `go mod graph`, `next dev` and `tsc --watch` used to be hidden behind the success line; only pass/fail work is wrapped now (docs/hook.md § What it wraps).
- **Help, version, JSON and log output is never wrapped** (docs/hook.md § What it wraps), nor the listing forms of git write commands (`git stash list`, `git worktree list`, `git tag -l`): there the stdout is the answer, not noise.

## 0.3.0 (security review of 0.2.0)

- **The hook rewrites fewer commands.** Comments, command and process substitution, redirects other than `2>&1` and ANSI-C quoting leave the command alone in every mode (docs/hook.md § What it wraps). Before, `npm test # note; rm -rf x` became a wrapped `npm test` followed by an unwrapped `rm`.
- **`ask` and `deny` rules apply in every mode**, `bypassPermissions` and `RUN_TOOL_HOOK=always` included, and only read-only filters follow a wrapped executor without a rule (docs/hook.md § Permissions). Before, `| awk 'BEGIN{system(…)}'`, `| tee file` and `| sort -o file` passed as filters.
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
