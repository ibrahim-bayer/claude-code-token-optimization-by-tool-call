# run-tool — specification

This is the contract the tool was built from: a coding agent (`claude -p`, non-interactive) implemented it, then the result was reviewed, tested on held-out data and fixed by hand (see CHANGELOG.md § Changes after independent review).

A command runner for coding agents that keeps command output out of the model's context.
Success returns `0` (see § Success for the exceptions). Failure returns a deterministic extract of the error, never a model summary.
The full output always goes to a log file on disk, and the extract points into it by line number.

It is a general tool: it must work for any project and language, not just one repo.

## Why (measured, so you know what matters)

Over 14 days of real agent sessions, Bash output took about 27% of all input tokens.

- Reads (`cat`, `grep`, `sed`, `git diff`) make up 18% of that. Their output IS the work, so this tool must never be used for them.
- Executor commands (test, build, install, lint, typecheck, git write, deploy, curl) are the target.
- Failed executor outputs are usually short (median about 25 lines). Long ones are where extraction matters.
- A naive error regex finds nothing in 55% of failures. It also produces false positives, such as a React "hydration error" warning on stderr while the real failure is the summary line at the end.
- The summary line ("Tests 2 failed | 11 passed") is almost always among the last lines.

## Hard constraints

- Node >= 20, ESM (`.mjs`), **zero npm dependencies**, nothing installed from the network.
- Tests use `node --test`; run them with `node --test test/*.test.mjs`.
- Work only inside the repository. Do not read or write anything outside it, except temp dirs your tests create under `os.tmpdir()`.
- `fixtures/corpus-dev.jsonl` holds real agent-session data and is not published. It is gitignored: never commit it, and never copy its contents into committed test fixtures verbatim (write synthetic fixtures modelled on what you see).
- Commit your work in small commits.

## Layout

```
bin/run.mjs            CLI
bin/mcp.mjs            MCP stdio server exposing one tool: run
src/exec.mjs           spawn, merge streams, timeout, log file, retention
src/clean.mjs          ANSI strip, \r resolution, long-line cut
src/extract.mjs        extract(text, opts) -> string            (pure, no I/O)
src/warnings.mjs       extractWarnings(text, opts) -> string    (pure, no I/O)
src/parsers/<name>.mjs one file per output format
src/format.mjs         block rendering, dedupe, stack-frame folding, budget
scripts/replay.mjs     replay fixtures/corpus-dev.jsonl and print the metrics below
test/                  node:test files + synthetic fixtures
README.md              usage, MCP registration example (documentation only)
```

## Execution contract (src/exec.mjs)

- Run `bash -o pipefail -c <command>` with `stdin` ignored, `cwd` = option or `process.cwd()`, and the env inherited.
- Merge stdout and stderr into **one stream, in arrival order**.
- Use a new process group (`detached: true`). On timeout send SIGTERM to the group, then SIGKILL after 5 s. A timeout reports exit code **124** with the flag `timeout`. Any other death by signal reports exit `128 + signo`.
- Write the log as the **cleaned** text (see clean.mjs) to `$RUN_TOOL_LOG_DIR`, or `~/.cache/run-tool/logs/` when that is unset.
  - File name: `<YYYYMMDDTHHMMSS>-<pid>-<slug of first 40 chars of command>.log`.
  - Line N of the log file must equal line N that the extract refers to as `L<N>`. Test this with real files.
- Log cap: when cleaned output exceeds 20 MB, keep the first 2 MB and the last 18 MB with one marker line in between. Document that line numbers after the marker shift.
- Retention, run on every invocation: delete logs older than 7 days, then delete the oldest until the directory is at most 200 MB.
- Write `last` (a text file containing the latest log path) in the log dir. `run --last` prints it.

## Clean contract (src/clean.mjs)

- Strip ANSI/VT escape sequences (CSI, OSC, and single-char escapes).
- For each line, keep only the text after the last bare `\r` (progress bars). `\r\n` is a normal newline.
- Do not collapse duplicates here: the log must keep 1:1 lines.

## Output contract

### Success (exit 0)

- When `showWarning` is false: exactly `0`. Nothing else, not even the log path. The CLI prints `0\n`.
  - Exception: skipped, todo or retried tests, a test run in which nothing passed, or warnings: `0 (42 passed, 3 skipped, 1 retried; log=<path>)`.
  - Exception: a command that changes state (migration, deploy, publish) returns its whole output, up to 30,000 characters.
- When `showWarning` is true and there are no warnings (and no exception above): exactly `0`.
- When `showWarning` is true and there are warnings:

```
0
warnings: <N> (<U> unique) log=<path>
L12: <line>
3× L40,L77,L91: <normalised line>
… +<K> more unique warnings
```

- Warning detection: lines matching `\bwarn(ing)?\b`, `WARN`, `deprecat`, and `⚠`, case-insensitive.
  - Exclude lines like `0 warnings`, and `--warning` flags echoed in commands.
  - Group by a normalised form: digits become `N`, hex runs of 6 or more characters become `H`, and line:col pairs become `N:N`.
- Cap the warnings section at the budget.

### Failure (exit != 0)

Header line, always first:

```
exit=<code> profile=<parser name|generic|short> lines=<total log lines> log=<path>[ timeout]
```

A short failure (whole output returned) has the header `exit=<code>[ timeout]` only: the log path would add ~100 chars to most failures and tell the reader nothing new. A long failure keeps the absolute log path, since file-read tools do not expand `~`.

Then one of two bodies.

1. **Short**: the cleaned text has 60 lines or fewer AND is within the budget. Return it whole, after consecutive-duplicate collapse. This is `profile=short`, with no `L` prefixes. An empty output is fine: the header alone.
2. **Long**: return blocks in log order.

```
L<a>-L<b>:
<lines>
```

Blocks are separated by one blank line. When something was dropped, the last line reads:

```
… +<K> more blocks (<first few L-ranges>) — see log
```

### Budget and priority (long body)

- `budgetChars` defaults to 6000 (about 1500 tokens). The body must never exceed it; the header is not counted. Test this as a property over all fixtures.
- Fill in this order:
  1. **Reserve the tail**: the last 15 non-empty lines of the output, about 1500 chars at most. This is always included.
  2. **Parser blocks**, earliest first: the root cause is usually the first error. Stop adding when the budget is spent.
  3. **Generic hits**, only if no parser matched, or if budget remains and the generic hits are not already covered.
- Overlapping or adjacent blocks merge.

### Shaping inside blocks (src/format.mjs)

- **Consecutive identical lines**: `<line> (×N)`.
- **Repeated messages across blocks**: when the same normalised message appears more than once, show it once with `(×N, also L…)`.
- **Stack frames**:
  - Folding: keep at most 3 project frames per trace, and replace the rest with `    (+N frames)`.
  - Node frames are lines matching `^\s+at `. Python frames are `File "...", line N` lines plus the line after each.
  - A frame is a library frame when it contains `node_modules`, `node:internal`, `internal/`, `site-packages`, or `<anonymous>`. Library frames are dropped first.
- **Long lines**: a line over 400 chars is cut to 400 and followed by `…(+N chars)`.

## Parsers (src/parsers/)

Each parser exports `{ name, detect(lines): number (0..1 confidence), blocks(lines): [{start, end, priority}] }`, where `start` and `end` are 0-based inclusive.

- The parser with the highest `detect` score of at least 0.5 wins.
- Detect from the **output content**, never from the command name. The command is only a tie-break hint.
- More than one format can appear in one output, for example pnpm wrapping vitest. Let the winner run first, then add the `npm/pnpm` blocks.

Required parsers:

| name | detect signals | blocks |
|---|---|---|
| tap | `TAP version`, `^\s*not ok \d+` | each `not ok` line plus its indented YAML up to `...`, and the `# fail N` / `# pass` summary |
| jest-vitest | `FAIL `, `●`, `×`/`✗`, `Test Files`, `Tests:` | each failing test block (from the `●`/`FAIL`/`×` line to the next test header or a blank-blank), and the summary lines |
| playwright | `✘`, a `N) [project] › file:line:col ›` failure header (project optional), `\d+ failed`, `Error: expect(` | each failed test block plus the summary |
| tsc | `\(\d+,\d+\): error TS\d+` or `:\d+:\d+ - error TS\d+` | each error line plus its continuation lines (indented, or the code frame with `~~~`) |
| eslint | file header line, then `^\s+\d+:\d+\s+error` | error lines with their file header; skip `warning` rows on failure |
| nextjs-build | `Failed to compile`, `Type error:`, `Build error occurred` | from the marker to the next blank-blank, or 25 lines |
| python | `Traceback (most recent call last)`, `^\w+Error:`, pytest `FAILED`, `=+ FAILURES =+` | the last traceback block, the pytest failure sections, and the summary line |
| go | `--- FAIL`, `^FAIL\t`, `panic:` | each `--- FAIL` block, and the panic plus first goroutine frames |
| rust | `error\[E\d+\]`, `^error:`, `test result: FAILED` | from each `error[..]`/`error:` to the blank line, `failures:` sections |
| npm-pnpm | `npm ERR!`, `ERR_PNPM_`, ` ELIFECYCLE`, `ERR! code` | those lines plus the 3 lines before each, deduped |
| docker | `ERROR [`, `------`, `failed to solve` | each `------`-fenced block, and the `ERROR:` lines |
| git | `^fatal:`, `^error:`, `CONFLICT`, `! \[rejected\]`, `hint:` | those lines (`hint:` lines folded to 2) |
| generic | always 0.1 | an error regex hit with context −2/+5, merged |

The generic regex must include: `\berror\b`, `ERR!`, `\bfatal\b`, `\bpanic\b`, `Exception`, `Traceback`, `\bFAIL(ED)?\b`, `✕✗✘×`, `AssertionError`, `^not ok\b`, `Cannot find`, `No such file`, `command not found`, `Permission denied`, `ENOENT`, `EACCES`, `ECONNREFUSED`, `timed out`, `exit(ed)? (with )?code [1-9]`.

The negative list (a line matching it is never a hit) includes: `\b0 errors?\b`, `\bno errors?\b`, `warning`, `deprecat`, `hydration`, `--error`, `errorCode`/`ErrorCode` identifiers in source-looking lines, and `error\.(ts|js|tsx)` file names in listings.

## CLI (bin/run.mjs)

```
run [--show-warning] [--cwd DIR] [--timeout SEC] [--budget CHARS] -- <command string>
run --last
```

- The process exit code equals the command's exit code. The extract goes to stdout.
- The default timeout is 600 s.

## MCP server (bin/mcp.mjs)

- Use stdio, JSON-RPC 2.0 with one JSON message per line, and protocolVersion `2025-06-18`. Implement it by hand: no SDK.
- Handle `initialize`, `notifications/initialized`, `ping`, `tools/list`, and `tools/call`. Unknown methods return error `-32601`.
- Tool `run`, inputSchema:
  - `command` (string, required)
  - `cwd` (string)
  - `showWarning` (boolean, default false)
  - `timeoutSec` (number, default 600)
- Result: `{content:[{type:"text", text}], isError: exit !== 0}`.
- The tool description must tell the model when to use it and when not to (keep it short):
  - **Use** it for commands where only pass/fail matters: tests, builds, installs, lint, typecheck, formatters, git commit/push/fetch/rebase/worktree, deploys, migrations.
  - **Do not use** it to read files or search code (`cat`, `grep`, `sed`, `head`, `git diff/log/show`), or when the command's stdout is the data you need (`curl` GET bodies, `kubectl get`, `ls`, `jq`). Use the normal shell for those.
  - On failure it returns an extract with `L` line ranges. Read more of the log by line range (`sed -n 'A,Bp' <log>`), never the whole log.

## Tests (must pass)

- **exec**:
  - `false | cat` gives exit 1 (pipefail).
  - Stderr is captured, and interleaved with stdout in order (`echo a; echo b >&2; echo c`).
  - Timeout gives exit 124 with the `timeout` flag, and leaves no orphan child (`sleep 100 & wait`).
  - A signal gives 128+n.
  - Log retention by age and size works (use a temp log dir).
  - The log line numbers match the `L` refs.
- **clean**: ANSI is stripped, progress bars resolve via `\r`, and `\r\n` is preserved.
- **extract**:
  - One synthetic fixture per parser, asserting that the key error lines are present and the noise lines absent.
  - The budget property holds over every fixture and over `fixtures/corpus-dev.jsonl` failures.
  - The short path returns the text whole.
  - The tail is always present.
  - The vitest-with-hydration-warning case returns the failing test and the summary, not the warning.
- **warnings**: grouping and counts.
- **mcp**: spawn `bin/mcp.mjs`, then send initialize, tools/list, and tools/call (one success, one failure) and assert the results.

## Replay metric (scripts/replay.mjs) — acceptance

For every **failure** record (`exit != 0`) in `fixtures/corpus-dev.jsonl`, where each line is `{id, cls, command, exit, output, next}`:

1. Run `extract(output, {exitCode: exit, command, logPath: "/tmp/x.log"})`. Records come from transcripts, so treat `output` as already cleaned.
2. **Cited identifiers**:
   - Collect every token in `output` matching `/[A-Za-z_@][\w@.\/:-]*\w/g` with length >= 6, or `/\bTS\d{4}\b/`.
   - A token is cited when it also appears as a substring of `next` (the agent's next messages).
   - Exclude tokens that appear in `command`, and tokens found in more than 2% of all corpus outputs (a stop list, computed over the corpus).
3. **recall** = the share of cited identifiers that also appear in the extract. Count it micro-averaged over identifiers.
4. Report the following, split into two buckets: `short` (60 lines or fewer, passthrough) and `long` (more than 60):
   - record count
   - number of records with at least one cited identifier
   - micro recall
   - the 10 worst records by recall, with id and missing tokens
   - average chars in vs out
   - the max out/budget ratio

Acceptance: `long` recall >= 0.95, the budget is never exceeded, and every test passes. When recall misses, improve the parsers or the generic rules. Do not special-case corpus ids or strings.

## Done

- Every test passes.
- `node scripts/replay.mjs` meets acceptance.
- README written.
- Work committed.

Print a final summary: the files written, the test count, and the replay numbers.
