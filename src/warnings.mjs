// extractWarnings(text, opts) -> string. Pure: no I/O.
// Returns '' when there are no warnings, else the section printed under `0`.
import { toLines, cutLine } from './clean.mjs';

const WARN = /\bwarn(ing)?\b|WARN|deprecat|⚠/i;
const ZERO = /\b(0|no) warnings?\b/i;
const FLAG = /(^|\s)--?[\w-]*(warn|deprecat)[\w=,-]*/gi;

export function isWarning(line) {
  if (!WARN.test(line)) return false;
  if (ZERO.test(line)) return false;
  // `--warning`-style flags echoed in commands: ignore the flag text itself
  const stripped = line.replace(FLAG, ' ');
  return WARN.test(stripped);
}

export function normalizeWarning(line) {
  return line
    .trim()
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{6,}\b/gi, 'H')
    .replace(/\d+:\d+(?::\d+)?/g, 'N:N')
    .replace(/\d+/g, 'N');
}

// pnpm prints some warnings in a box: the top border only names it, the message is inside.
const BOX_TOP = /^\s*[╭┌╔]([^╮┐╗]*)[╮┐╗]\s*$/;
const BOX_ROW = /^\s*[│║](.*)[│║]\s*$/;
const BOX_END = /^\s*[╰└╚]/;

// The box that starts at lines[i] as one line, or null when it is not a closed box.
function boxAt(lines, i) {
  const top = BOX_TOP.exec(lines[i]);
  if (!top) return null;
  const body = [];
  for (let j = i + 1; j < lines.length; j++) {
    if (BOX_END.test(lines[j])) {
      const title = top[1].replace(/[─━═]+/g, ' ').trim();
      return { text: `${title}: ${body.join(' ')}`, end: j };
    }
    const row = BOX_ROW.exec(lines[j]);
    if (!row) return null;
    if (row[1].trim()) body.push(row[1].trim());
  }
  return null;
}

export function groupWarnings(lines) {
  const groups = new Map();
  let total = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!isWarning(lines[i])) continue;
    const box = boxAt(lines, i);
    const text = box ? box.text : lines[i];
    total++;
    const key = normalizeWarning(text);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, first: text, lines: [] }));
    g.lines.push(i + 1);
    if (box) i = box.end;
  }
  return { total, groups: [...groups.values()] };
}

const MAX_REFS = 3;

export function extractWarnings(text, { budgetChars = 6000, logPath = '' } = {}) {
  const { total, groups } = groupWarnings(toLines(text));
  if (!total) return '';
  const out = [`warnings: ${total} (${groups.length} unique) log=${logPath}`];
  let used = out[0].length;
  const reserve = 60;
  let shown = 0;
  for (const g of groups) {
    let line;
    if (g.lines.length === 1) line = `L${g.lines[0]}: ${cutLine(g.first.trim())}`;
    else {
      const refs = g.lines.slice(0, MAX_REFS).map((n) => `L${n}`).join(',') + (g.lines.length > MAX_REFS ? ',…' : '');
      line = `${g.lines.length}× ${refs}: ${cutLine(g.key)}`;
    }
    if (used + 1 + line.length > budgetChars - reserve) break;
    out.push(line);
    used += 1 + line.length;
    shown++;
  }
  if (shown < groups.length) out.push(`… +${groups.length - shown} more unique warnings`);
  let s = out.join('\n');
  if (s.length > budgetChars) s = s.slice(0, budgetChars - 1) + '…';
  return s;
}
