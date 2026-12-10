# Reference: library, logs, output format, parsers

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
- **File name:** `<YYYYMMDDTHHMMSS>-<pid>-<slug>.log`, where the slug comes from the first 24 chars of the command.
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
