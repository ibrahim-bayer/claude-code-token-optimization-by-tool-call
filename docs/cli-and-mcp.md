# CLI and MCP server

The short version is in the [README](../README.md). From a clone instead of a global install, use `node /path/to/clone/bin/run.mjs` where this page says `run-tool`.

## CLI

```
run-tool [--raw] [--show-warning] [--explain-success] [--filtered] [--cwd DIR] [--timeout SEC] [--budget CHARS] [--large-output BYTES] -- <command string>
run-tool [options] -- <program> <arg>...   # an argument list, each argument quoted
run-tool --last          # print the path of the latest log
```

- The command runs as `bash -o pipefail -c <command>`, with stdout and stderr merged in arrival order.
- **One word after `--` is a shell string**, run as written: `run-tool -- 'npm test 2>&1 | tail -5'`. **Several words are an argument list**, as your shell split them, and each is quoted again: `run-tool -- printf '%s\n' 'a; b'` prints `a; b` and runs nothing else.
- The CLI exits with the command's exit code.
- **`--explain-success` and `--filtered` are what the hook passes.** A success then says what happened, or shows the output (see [Claude Code hook](hook.md)). Without them a success is `0`, or `0 (42 passed, 3 skipped; log=…)` when tests were skipped or retried, none passed, or there were warnings.
- **A migration, deploy or publish returns its whole output** (see [What it wraps](hook.md#what-it-wraps)), on success and on failure, up to 30,000 characters; above that the middle is cut and the log named.
- **`--raw` is the per-call opt-out.** It prints the whole cleaned output, as the log holds it, instead of `0` or the error extract. The log is still written and the exit code is the command's. Use it when you need the full output of this one call; the next call is summarised again. Without it an agent that needs the output tends to `cat` the log, which costs a second call.
- The default timeout is 600 s. On timeout:
  - The whole process group gets SIGTERM, then SIGKILL 5 s later.
  - The exit code is 124 and the header ends in ` timeout`.
- A command killed by a signal exits with 128 + signo.
- **Stopping run stops the command.** SIGINT, SIGTERM and SIGHUP (Ctrl-C, Esc in Claude Code, a closed terminal) go to the command's whole process group, the log is still written, and run exits with 128 + signo. A SIGKILL of run cannot be forwarded: the command then keeps running.

Success:

```
$ run-tool -- npm test
0
$ run-tool --show-warning -- npm run build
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
$ run-tool -- pnpm test
0
warning: large output: 412 KB, 8210 lines (over 100 KB; ~118k tokens to read whole). Read line ranges of the log, and consider a quieter command (e.g. --silent, a dot reporter). log=/home/me/.cache/run-tool/logs/…-pnpm-test.log
```

- **Why 100 KB:** a log that size costs ~30k tokens or more to read whole, and Claude Code's Bash tool keeps only ~30k chars of a result. The warning tells the reader to read ranges, and tells the user the command is noisy.
- **Where it goes:** on success, under the `0` line (with the log path, unless that line already names it). On failure, right under the header. On failure it counts toward the budget; with a very small budget it shortens to `warning: large output: 412 KB (~118k tokens)`, or is left out.
- **Threshold:** `--large-output BYTES`, the `RUN_TOOL_LARGE_OUTPUT_BYTES` env var, or the MCP argument `largeOutputBytes`. `0` turns it off. The exit code never changes.

## MCP server

`run-tool-mcp` (`bin/mcp.mjs`) is a stdio MCP server (JSON-RPC 2.0, one message per line, protocol `2025-06-18`), written by hand with no SDK. It exposes one tool, `run`:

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
      "command": "run-tool-mcp",
      "env": { "RUN_TOOL_LOG_DIR": "/absolute/path/to/logs" }
    }
  }
}
```

With Claude Code: `claude mcp add run-tool -- run-tool-mcp`. From a clone, use `node /path/to/clone/bin/mcp.mjs` in place of `run-tool-mcp`.
