# run-tool: keep shell output out of your AI agent's context window

[![M8ven Score](https://m8ven.ai/badge/mcp/ibrahim-bayer-claude-code-token-optimization-by-tool-call-gaxse3?v=389d1e793f6a77a22792d895e34f014e)](https://m8ven.ai/mcp/ibrahim-bayer-claude-code-token-optimization-by-tool-call-gaxse3?s=readme)

**run-tool** cuts the tokens AI coding agents spend reading shell output. A passing test, build or install comes back as one line. A failing one comes back as the errors that matter, not the 400 lines of logger noise around them. It ships as a **Claude Code hook**, an **MCP server** and a **CLI**, has no dependencies, and uses no LLM: the error extract is deterministic, so there is no extra model call and no invented error text.

## Before and after

The same failing test run ([`examples/noisy-test`](examples/noisy-test): four tests, 350 lines of logger output, one real failure), run for real both ways.

**Plain Bash: 405 lines, about 8,900 tokens** (shortened here)

```
$ node --test cart.test.mjs
TAP version 13
# 2026-12-10T10:15:00.000Z [DEBUG] CartService loading line item 0 from the product-service cache
# 2026-12-10T10:15:00.000Z [DEBUG] CartService loading line item 1 from the product-service cache
… 359 more lines like these …
not ok 3 - merging a guest cart sums the quantities of shared items
…
```

**With run-tool: 53 lines, about 550 tokens** (`…` marks lines cut for this page)

```
$ node --test cart.test.mjs
exit=1 profile=tap lines=405 log=/home/me/.cache/run-tool/logs/…-node-test-cart-test-mj.log
L1-L10:
TAP version 13
# 2026-12-10T10:15:00.000Z [DEBUG] CartService loading line item 0 from the product-service cache
…

L363-L405:
not ok 3 - merging a guest cart sums the quantities of shared items
  ---
  location: '…/cart.test.mjs:21:1'
  error: |-
    Expected values to be strictly deep-equal:
    + actual - expected

      {
    +   sku1: 5
    -   sku1: 6
      }
  code: 'ERR_ASSERTION'
…
# tests 4
# pass 3
# fail 1
```

A passing run is one line, for example `0 (exit 0; 42 passed, 3 skipped; 412 lines of output hidden by run-tool; log=…)`. It still says what was skipped, retried or warned about. Migrations, deploys and publishes keep their whole output. The tokens are estimated at 3.5 bytes each.

## The numbers

- **Bash output was about 27% of all input tokens** in 14 days of real agent sessions on a large TypeScript monorepo.
- **Failing commands: 16,935 → 3,188 tokens (−81%)** across 7 live commands. Long failures shrink the most: eslint 8,571 → 361, jest 7,075 → 1,600.
- **Successful commands: 17,791 tokens → one line each** across 7 live commands.

Read these with their limits: the 27% is the size of the pool, not the saving. On a codebase whose own tooling already compacts output, a replay saved 0.04–1.45% of all input tokens, and a 3-run A/B test was within noise. Agents that already filter their own output (`npm test 2>&1 | tail -80`) gain less; agents and projects that don't gain a lot. The full results, caveats included, are under [Measured results](#measured-results).

## Quick start

Requires Node.js >= 20 on Linux or macOS with bash (Windows: use WSL). There are no dependencies and nothing to build.

```bash
npm install -g claude-code-token-optimization-by-tool-call   # puts run-tool, run-tool-hook and run-tool-mcp on PATH
npm install claude-code-token-optimization-by-tool-call   # or as a library (see Library)
```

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

> **The hook wraps only commands your settings already allow.** Outside `bypassPermissions` (and `plan`, where it does nothing) it wraps a command only when allow rules cover every part of it (`npm test && git log -1` also needs a `git log` rule). For example:
>
> ```json
> { "permissions": { "allow": ["Bash(npm test:*)", "Bash(npm run build:*)", "Bash(npx tsc:*)"] } }
> ```
>
> Without them it leaves the command alone and, once per session, says so (and names the rule to add for the executor). In `bypassPermissions` mode no rule is needed. `RUN_TOOL_HOOK=always` wraps without a rule, but then Claude Code asks you to approve the rewritten `node …/run.mjs …` command each time: use it only where that is already allowed. Why, and the other modes: [docs/hook.md](docs/hook.md#permissions).

**MCP server** (any MCP-capable agent):

```bash
claude mcp add run-tool -- run-tool-mcp
```

> **The `run` tool is a shell with no rules of its own.** Claude Code's `Bash(…)` allow, ask and deny rules do not apply to an MCP tool: choosing "always allow" for `mcp__run-tool__run` lets the agent run any command without a prompt. Allow it only where you would allow every Bash command, or keep it on ask.

**CLI:**

```bash
run-tool -- npm test
```

From a clone instead of a global install (`git clone https://github.com/ibrahim-bayer/claude-code-token-optimization-by-tool-call.git`, then `npm test` to check it), use `node /path/to/clone/bin/hook.mjs`, `bin/mcp.mjs` and `bin/run.mjs` where this page says `run-tool-hook`, `run-tool-mcp` and `run-tool`.

## Why

- **Tool output is paid for many times.** A coding agent re-reads its whole context on every API call. So 8,000 tokens of passing-lint output, printed once, is paid for again on each of the next dozens of calls.
- **Executors are the target, reads are not.** Reads (`cat`, `grep`, `git diff`) are the agent's work and must stay untouched. Executors (tests, builds, installs, lint, typecheck, git writes) mostly need one fact: did it pass? When they fail, the agent needs the failure, not the noise around it.

## Measured results

The results are reported in full, including the parts that did not go our way.

**Live commands, output not piped** (a NestJS service, the way an agent runs them when it does not filter output itself):

| | Plain Bash | run-tool |
|---|---|---|
| 7 successful commands (install, build, tsc, eslint, jest, nest, node --test) | 17,791 tokens | bare CLI form: `0`, about 7 tokens in all. Hook mode prints one line each, about 280 tokens in all (estimated at 3.5 bytes per token) |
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

The hook applies this split for you; the rules it uses are in [docs/hook.md](docs/hook.md#what-it-wraps).

## Claude Code hook

`run-tool-hook` is a `PreToolUse` hook for the `Bash` tool. It rewrites the agent's own commands, one pipeline at a time, so `cd app && npm ci && npm test 2>&1 | tail -40; git log -1` wraps only `npm ci` and the `npm test` pipeline. Reads, unknown programs, state changes, interactive commands and anything with a heredoc, `&`, a comment or a substitution run exactly as written.

- `RUN_TOOL_HOOK=off` disables the hook.
- `RUN_TOOL_HOOK=always` wraps without a permission decision (see the note in [Quick start](#quick-start)).
- `RUN_TOOL_HOOK_EXTRA=<regex>` marks more commands as executors, e.g. `^\./scripts/ci\.sh`.
- `RUN_TOOL_RAW=1` in front of one command (`RUN_TOOL_RAW=1 pnpm test`) runs it as written, with its whole output. The CLI has `--raw` and the MCP tool `raw` for the same.

Rules read, wrapped and skipped commands, timeouts and permission modes: **[docs/hook.md](docs/hook.md)**.

## MCP server

`run-tool-mcp` is a stdio MCP server, written by hand with no SDK, exposing one tool, `run` (`command`, and optionally `cwd`, `raw`, `showWarning`, `timeoutSec`, `largeOutputBytes`). It returns `{content:[{type:"text", text}], isError: exit !== 0}`. See the warning in [Quick start](#quick-start) before you allow it. Arguments, cancellation and a registration example: **[docs/cli-and-mcp.md](docs/cli-and-mcp.md)**.

## CLI

```bash
run-tool -- npm test               # a shell string; the exit code is the command's
run-tool --raw -- npm test         # the whole cleaned output, as the log holds it
run-tool --last                    # print the path of the latest log
```

Success is `0` (or `0 (42 passed, 3 skipped; log=…)` when there is something to say); failure is a header plus the extract. Options, the large-output warning and timeouts: **[docs/cli-and-mcp.md](docs/cli-and-mcp.md)**.

## Library

```js
import { clean, tailLines, headLines, extract, largeOutput, run } from 'claude-code-token-optimization-by-tool-call';

const text = clean(rawCiLog);          // ANSI, CI markers, \r redraws, control chars
const summary = extract(text, { exitCode: 1, logPath });
```

The exports (`clean`, `extract`, `run`, `hookDecision`, …) are listed in [docs/reference.md](docs/reference.md#library).

## Logs

- Every run writes its cleaned output to `$RUN_TOOL_LOG_DIR`, or `~/.cache/run-tool/logs/`. The extract refers to it as `L<a>-L<b>`: line N of the file is exactly `L<N>`. To read more, ask for a line range (`sed -n '180,230p' <log>`), not the whole file.
- **Logs are private, not masked.** They hold the full output, tokens and passwords included. A directory run-tool creates is `0700`, files are `0600`.
- Logs are deleted after 7 days, and the oldest go first above 200 MB.

Format, cap and retention: [docs/reference.md](docs/reference.md#logs). The extract's format and the parsers (tap, jest-vitest, playwright, tsc, eslint, nextjs-build, python, go, rust, npm-pnpm, docker, git, prettier, generic): [docs/reference.md](docs/reference.md#output-format).

## More

- [docs/hook.md](docs/hook.md): what the hook wraps and leaves alone, permissions, switches
- [docs/cli-and-mcp.md](docs/cli-and-mcp.md): CLI options, MCP arguments
- [docs/reference.md](docs/reference.md): library, logs, output format, parsers, design decisions
- [CHANGELOG.md](CHANGELOG.md) and [SPEC.md](SPEC.md)

## About

run-tool was built by **[IB Group](https://ibgroup.dev)**, the team behind **[LeanCart](https://leancart.global)**, a multi-tenant e-commerce SaaS platform built for zero-developer store management, and is used there in day-to-day agent-driven development. That workflow made token cost and context-window size a daily engineering concern, and this tool came out of it.

The tool itself was built by a coding agent from [SPEC.md](SPEC.md). It was then reviewed, measured on held-out agent sessions and hardened by hand.

## License

[MIT](LICENSE) © ibrahim-bayer
