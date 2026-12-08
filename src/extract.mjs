// extract(text, opts) -> string. Pure: no I/O.
//
// Success (exit 0): `0`, or `0 (…counts)` when tests were skipped or retried or
// something warned, or `0` plus a warnings section when showWarning, plus the
// lines of a git write that say what it did. With explainSuccess (the hook) a
// small or already filtered output is shown instead, and `prettier --write`
// names the files it wrote.
// Failure: a header line, then either the whole (short) output or a set of
// `L<a>-L<b>:` blocks chosen by parser, within budgetChars.
// A command that changes state (a migration, a deploy) keeps all of its output.
import { toLines, cutLine } from './clean.mjs';
import { changesState } from './hook.mjs';
import { signals, signalText, needsAttention } from './signals.mjs';
import { pickParser, generic, npmPnpm } from './parsers/index.mjs';
import { renderBlocks, collapseConsecutive, droppedLine, mergeRanges } from './format.mjs';
import { extractWarnings, isWarning } from './warnings.mjs';

export const DEFAULT_BUDGET = 6000;
export const SHORT_MAX_LINES = 60;
export const TAIL_LINES = 15;
export const TAIL_MAX_CHARS = 1500;
const TRAILER_RESERVE = 110;
const MAX_FAILED_TRIES = 40;
const MIN_USEFUL = 40;
// Share of the budget that context fill (step 5) may use.
export const CONTEXT_FILL = 1;

// A short failure returns its whole output, so a log reference would only add
// ~100 chars to most failures: the header is then just the exit code.
// The long-failure log path stays absolute: a reader's file tool needs it as is.
export function header({ exitCode, profile, lines, logPath, timedOut }) {
  if (profile === 'short') return `exit=${exitCode}${timedOut ? ' timeout' : ''}`;
  return `exit=${exitCode} profile=${profile} lines=${lines} log=${logPath}${timedOut ? ' timeout' : ''}`;
}

// Last 15 non-empty lines, at most ~1500 chars (trimmed from the front).
export function tailBlock(lines, maxLines = TAIL_LINES, maxChars = TAIL_MAX_CHARS) {
  let end = lines.length - 1;
  while (end >= 0 && lines[end].trim() === '') end--;
  if (end < 0) return null;
  let start = end;
  let count = 0;
  let chars = 0;
  for (let i = end; i >= 0; i--) {
    if (lines[i].trim() === '') continue;
    const len = cutLine(lines[i]).length + 1;
    if (count > 0 && chars + len > maxChars) break;
    chars += len;
    count++;
    start = i;
    if (count >= maxLines) break;
  }
  return { start, end, priority: 3, tail: true };
}

export const HEAD_LINES = 10;
export const HEAD_MAX_CHARS = 1000;

// First 10 non-empty lines (~1000 chars): what ran and the first thing it said.
export function headBlock(lines, maxLines = HEAD_LINES, maxChars = HEAD_MAX_CHARS) {
  let count = 0;
  let chars = 0;
  let end = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    const len = cutLine(lines[i]).length + 1;
    if (count > 0 && chars + len > maxChars) break;
    chars += len;
    count++;
    end = i;
    if (count >= maxLines) break;
  }
  return end < 0 ? null : { start: 0, end, priority: 0, head: true };
}

function covered(b, selected) {
  // true when every line of b is inside some selected block
  outer: for (let i = b.start; i <= b.end; i++) {
    for (const s of selected) if (i >= s.start && i <= s.end) continue outer;
    return false;
  }
  return true;
}

function renderWithin(lines, selected, budget) {
  const body = renderBlocks(lines, selected);
  return body.length <= budget ? body : null;
}

/**
 * Choose and render blocks for a long failure output. Returns { profile, body }.
 */
export function longBody(lines, { command = '', budgetChars = DEFAULT_BUDGET } = {}) {
  const { winner } = pickParser(lines, command);
  const profile = winner ? winner.name : 'generic';
  const fillBudget = Math.max(0, budgetChars - TRAILER_RESERVE);

  const selected = [];
  const tail = tailBlock(lines);
  if (tail) {
    // the tail is always included; shrink it from the front if the budget is tiny
    let t = { ...tail };
    while (t.start < t.end && renderBlocks(lines, [t]).length > fillBudget) t.start++;
    selected.push(t);
  }

  let parserCands = [];
  if (winner) {
    parserCands = winner.blocks(lines).map((b) => ({ ...b }));
    if (winner !== npmPnpm && npmPnpm.detect(lines) >= 0.5) parserCands.push(...npmPnpm.blocks(lines));
    parserCands.sort((a, b) => b.priority - a.priority || a.start - b.start);
  }
  const genericCands = generic.blocks(lines);

  const dropped = [];
  let failures = 0;
  let current = renderBlocks(lines, selected);
  const tryAdd = (cand) => {
    if (covered(cand, selected)) return;
    if (cand.hit !== undefined && covered({ start: cand.hit, end: cand.hit }, selected)) return;
    if (failures >= MAX_FAILED_TRIES || fillBudget - current.length < MIN_USEFUL) {
      dropped.push(cand);
      return;
    }
    const whole = renderWithin(lines, [...selected, cand], fillBudget);
    if (whole !== null) {
      selected.push(cand);
      current = whole;
      return;
    }
    // largest prefix of the block that fits
    let lo = cand.start;
    let hi = cand.end - 1;
    let best = -1;
    let bestBody = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const body = renderWithin(lines, [...selected, { ...cand, end: mid }], fillBudget);
      if (body !== null) {
        best = mid;
        bestBody = body;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (best >= cand.start && bestBody !== current) {
      selected.push({ ...cand, end: best });
      current = bestBody;
      dropped.push({ ...cand, start: best + 1 });
    } else {
      dropped.push(cand);
    }
    failures++;
  };

  for (const c of parserCands) tryAdd(c);
  for (const c of genericCands) tryAdd(c);
  // 4-5. leftover budget: context. First the head of the output, then the
  // gaps between chosen blocks, smallest first. Context never brings back
  // warning lines or lines the parser calls noise (they were skipped on purpose).
  const ctxCap = Math.min(fillBudget, Math.round(budgetChars * CONTEXT_FILL));
  const isNoise = (l) => isWarning(l) || (winner?.noise ? winner.noise(l) : false);
  const runsOf = (r) => {
    const out = [];
    let start = -1;
    for (let i = r.start; i <= r.end + 1; i++) {
      const ok = i <= r.end && !isNoise(lines[i]);
      if (ok && start < 0) start = i;
      else if (!ok && start >= 0) {
        out.push({ start, end: i - 1 });
        start = -1;
      }
    }
    // a run of blank lines only would render as an empty `L<a>-L<b>:` block
    return out.filter((r) => lines.slice(r.start, r.end + 1).some((l) => l.trim()));
  };
  let tries = 0;
  const addContext = (r) => {
    if (ctxCap - current.length < MIN_USEFUL || tries > MAX_FAILED_TRIES || covered(r, selected)) return;
    const body = renderWithin(lines, [...selected, r], ctxCap);
    if (body !== null) {
      selected.push(r);
      current = body;
    } else tries++;
  };
  const head = headBlock(lines);
  if (head) for (const r of runsOf(head)) addContext(r);
  if (current.length < ctxCap) {
    const ranges = mergeRanges(selected);
    const gaps = [];
    for (let k = 0; k < ranges.length; k++) {
      const from = k === 0 ? 0 : ranges[k - 1].end + 1;
      if (ranges[k].start > from) gaps.push({ start: from, end: ranges[k].start - 1 });
    }
    const last = ranges[ranges.length - 1];
    if (last && last.end < lines.length - 1) gaps.push({ start: last.end + 1, end: lines.length - 1 });
    const runs = gaps.flatMap(runsOf).sort((x, y) => x.end - x.start - (y.end - y.start) || x.start - y.start);
    for (const r of runs) addContext(r);
  }

  const stillDropped = dropped.filter((d) => !covered(d, selected)).sort((a, b) => a.start - b.start);
  let body = current;
  if (stillDropped.length) body += (body ? '\n\n' : '') + droppedLine(stillDropped);
  if (body.length > budgetChars) body = body.slice(0, Math.max(0, budgetChars - 1)) + '…';
  return { profile, body };
}

// What a successful `git push` says about where to go next: the server's
// `remote:` lines carry the merge request or pull request link, and that is
// the one part of a push the agent cannot get anywhere else.
const PUSH_COMMAND = /\bgit\b[^|;&]*\bpush\b/;
const REMOTE_LINES_MAX = 8;
export function remoteLines(text, command) {
  if (!PUSH_COMMAND.test(command)) return '';
  const seen = new Set();
  for (const l of toLines(text)) {
    const m = /^remote:\s*(\S.*)$/.exec(l.trim());
    if (m) seen.add(cutLine('remote: ' + m[1]));
    if (seen.size >= REMOTE_LINES_MAX) break;
  }
  return [...seen].join('\n');
}

// The files `prettier --write` changed: the agent has to read them again
// before it edits, and the success line alone does not say which they are.
const PRETTIER_WRITE = /\bprettier\b[^|;&]*\s(--write|-w)(\s|=|$)/;
const PRETTIER_FILE = /^(\S.*\.[A-Za-z0-9]+) \d+(?:\.\d+)?m?s((?: \((?:unchanged|cached)\))*)$/;
const REWRITTEN_MAX = 20;
export function rewrittenLines(text, command) {
  if (!PRETTIER_WRITE.test(command)) return '';
  let total = 0;
  const written = [];
  for (const l of toLines(text)) {
    const m = PRETTIER_FILE.exec(l.trim());
    if (!m) continue;
    total++;
    if (!m[2]) written.push(m[1]);
  }
  if (!total) return '';
  const head = `prettier wrote ${written.length} of ${total} files`;
  if (!written.length) return head;
  const rest = written.length - REWRITTEN_MAX;
  const more = rest > 0 ? [`… +${rest} more (see log)`] : [];
  return [`${head}:`, ...written.slice(0, REWRITTEN_MAX).map((f) => cutLine(f)), ...more].join('\n');
}

// What a successful git write did: the new commit, where HEAD is, a commit a
// rebase dropped. Dropped commits come first, so a cap never loses them.
const GIT_RECORD_COMMAND = /\bgit\b[^|;&]*\s(commit|rebase|merge|cherry-pick|revert|pull|am)\b/;
const GIT_DROPPED = /^(dropping [0-9a-f]{7,} |(warning: )?skipped previously applied commit )/;
const GIT_DONE = /^(\[[^\]]*[0-9a-f]{7,40}\] |Successfully rebased |HEAD is now at |Updating [0-9a-f]+\.\.[0-9a-f]+)/;
const GIT_LINES_MAX = 10;
export function gitLines(text, command) {
  if (!GIT_RECORD_COMMAND.test(command)) return '';
  const dropped = [];
  const done = [];
  for (const l of toLines(text)) {
    if (GIT_DROPPED.test(l)) dropped.push(cutLine(l));
    else if (GIT_DONE.test(l)) done.push(cutLine(l.trimEnd()));
  }
  const all = [...dropped, ...done];
  const rest = all.length - GIT_LINES_MAX;
  return [...all.slice(0, GIT_LINES_MAX), ...(rest > 0 ? [`… +${rest} more (see log)`] : [])].join('\n');
}

// An explained success this small is shown as it is: hiding it saves a few
// tokens and loses what only it says (the new commit, where HEAD is now).
export const SMALL_SUCCESS_CHARS = 300;

// A state-changing command's output is kept whole, up to what Claude Code's own
// Bash tool keeps; beyond that its start and end, and where the rest is.
export const WHOLE_MAX_CHARS = 30_000;
function wholeOutput(text, { exitCode, timedOut, logPath, explainSuccess }) {
  const ok = exitCode === 0 && !timedOut;
  let body = text.replace(/\s+$/, '');
  if (isBinary(body)) body = `[binary output: ${text.length} chars, not shown; see log=${logPath}]`;
  else if (body.length > WHOLE_MAX_CHARS) {
    const head = WHOLE_MAX_CHARS / 3;
    const cut = body.length - WHOLE_MAX_CHARS;
    body = `${body.slice(0, head)}\n… ${cut} chars cut by run-tool; full log=${logPath} …\n${body.slice(head + cut)}`;
  }
  if (ok) return body || (explainSuccess ? '0 (exit 0, no output)' : '0');
  const h = header({ exitCode, profile: 'short', timedOut });
  return body ? `${h}\n${body}` : h;
}

export function extract(text, opts = {}) {
  const { exitCode = 1, command = '', logPath = '', budgetChars = DEFAULT_BUDGET, timedOut = false, showWarning = false, explainSuccess = false, filtered = false, largeOutputBytes = LARGE_OUTPUT_BYTES } = opts;
  if (changesState(command)) return wholeOutput(text, { exitCode, timedOut, logPath, explainSuccess });
  let big = largeOutputLine(text, largeOutputBytes);
  const found = exitCode === 0 && !timedOut ? signals(text) : null;
  const flagged = !!found && needsAttention(found);
  // The reader needs the log path to read ranges. A failure this large always has
  // it in its header, an explained success and a flagged one in their line; a
  // bare `0` does not.
  if (big && logPath && found && !explainSuccess && !flagged) big += ` log=${logPath}`;
  if (found) {
    // the warnings section of showWarning already gives their number
    const counts = signalText(showWarning ? { ...found, warnings: 0 } : found);
    let ok = '0';
    if (explainSuccess) ok = successLine(text, logPath, counts);
    else if (counts && flagged) ok = `0 (${counts}${logPath ? `; log=${logPath}` : ''})`;
    // Shown as it is: output that is small, or no longer than the line that
    // explains it, or, up to the budget, what the agent's own filters chose.
    const shown = explainSuccess ? text.trim() : '';
    const showMax = Math.max(ok.length, filtered ? budgetChars : Math.min(SMALL_SUCCESS_CHARS, budgetChars));
    if (shown && !isBinary(shown) && shown.length <= showMax) return shown;
    const parts = [ok, gitLines(text, command), remoteLines(text, command), explainSuccess ? rewrittenLines(text, command) : '', big];
    if (showWarning) parts.push(extractWarnings(text, { budgetChars, logPath }));
    return parts.filter(Boolean).join('\n');
  }
  // The line counts toward the budget: the body gets what is left. A tight
  // budget gets the short form, and none at all when even that leaves no room.
  if (big && big.length + 1 + MIN_USEFUL > budgetChars) {
    const b = largeOutput(text, largeOutputBytes);
    big = `warning: large output: ${kb(b.bytes)} (~${ktok(b.tokens)} tokens)`;
    if (big.length + 1 + MIN_USEFUL > budgetChars) big = '';
  }
  const bodyBudget = big ? budgetChars - big.length - 1 : budgetChars;
  return withLargeLine(failure(text, { exitCode, command, logPath, budgetChars: bodyBudget, timedOut, showWarning }), big);
}

// The large-output line goes right under the failure header, where it is seen first.
function withLargeLine(out, big) {
  if (!big) return out;
  const i = out.indexOf('\n');
  return i === -1 ? `${out}\n${big}` : `${out.slice(0, i)}\n${big}${out.slice(i)}`;
}

function failure(text, { exitCode, command, logPath, budgetChars, timedOut, showWarning }) {
  const lines = toLines(text);
  const n = lines.length;
  if (isBinary(text)) {
    const h = header({ exitCode, profile: 'binary', lines: n, logPath, timedOut });
    return `${h}\n[binary output: ${text.length} chars, not shown; see log]`;
  }
  if (n <= SHORT_MAX_LINES) {
    const body = collapseConsecutive(lines).join('\n');
    if (body.length <= budgetChars) {
      const h = header({ exitCode, profile: 'short', lines: n, logPath, timedOut });
      return body ? `${h}\n${body}` : h;
    }
  }
  // On failure, showWarning appends the warnings section; its share comes out of the budget.
  let warn = '';
  if (showWarning) {
    warn = extractWarnings(text, { budgetChars: Math.round(budgetChars * FAIL_WARN_SHARE), logPath });
  }
  const bodyBudget = warn ? budgetChars - warn.length - 2 : budgetChars;
  const { profile, body } = longBody(lines, { command, budgetChars: bodyBudget });
  const h = header({ exitCode, profile, lines: n, logPath, timedOut });
  const full = [body, warn].filter(Boolean).join('\n\n');
  return full ? `${h}\n${full}` : h;
}

const FAIL_WARN_SHARE = 0.25;

// Output above this many bytes (cleaned, as written to the log) gets a one-line
// warning. Claude Code's Bash tool keeps ~30k chars of a result; a log above
// 100 KB costs ~30k tokens or more to read whole, so the reader should read
// line ranges, and the command is a candidate for a quieter reporter.
export const LARGE_OUTPUT_BYTES = 100_000;
const CHARS_PER_TOKEN = 3.5;

// The threshold from RUN_TOOL_LARGE_OUTPUT_BYTES (0 turns the warning off), else the default.
export function largeOutputThreshold(env = process.env) {
  const v = env.RUN_TOOL_LARGE_OUTPUT_BYTES;
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : LARGE_OUTPUT_BYTES;
}

// Size of a command's output: bytes, lines and the token estimate of reading it whole.
export function outputSize(text) {
  const bytes = Buffer.byteLength(text || '');
  return { bytes, lines: text ? toLines(text).length : 0, tokens: Math.round((text || '').length / CHARS_PER_TOKEN) };
}

// null when the output is within the threshold (0 or a non-number turns the check off).
export function largeOutput(text, threshold = LARGE_OUTPUT_BYTES) {
  if (!(threshold > 0)) return null;
  const size = outputSize(text);
  return size.bytes > threshold ? { ...size, threshold } : null;
}

const kb = (n) => `${Math.round(n / 1000)} KB`;
const ktok = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export function largeOutputLine(text, threshold = LARGE_OUTPUT_BYTES) {
  const big = largeOutput(text, threshold);
  if (!big) return '';
  return `warning: large output: ${kb(big.bytes)}, ${big.lines} lines (over ${kb(threshold)}; ~${ktok(big.tokens)} tokens to read whole). Read line ranges of the log, and consider a quieter command (e.g. --silent, a dot reporter).`;
}

// An agent that did not call run itself (the hook rewrote its command) reads a
// bare `0` as the command's own output and goes looking for the real one: say
// what happened, in one line.
export function successLine(text, logPath, counts = '') {
  const n = text ? toLines(text).filter((l) => l.trim()).length : 0;
  if (!n) return '0 (exit 0, no output)';
  return `0 (exit 0; ${counts ? `${counts}; ` : ''}${n} line${n === 1 ? '' : 's'} of output hidden by run-tool; log=${logPath})`;
}

// Binary output (a NUL byte, or many U+FFFD from invalid UTF-8) is noise to a reader.
const BINARY_SAMPLE = 65536;
const BINARY_REPLACEMENT_SHARE = 0.1;
export function isBinary(text) {
  const s = text.slice(0, BINARY_SAMPLE);
  if (!s) return false;
  if (s.includes('\u0000')) return true;
  let bad = 0;
  for (const ch of s) if (ch === '�') bad++;
  return bad / s.length > BINARY_REPLACEMENT_SHARE;
}

// Body of an extract (everything after the header line).
export function bodyOf(out) {
  const i = out.indexOf('\n');
  return i === -1 ? '' : out.slice(i + 1);
}
