// Block rendering: stack-frame folding, consecutive-duplicate collapse,
// cross-block message dedupe, long-line cut.
import { cutLine } from './clean.mjs';

const NODE_FRAME = /^\s+at\s+\S/;
// V8 frames without the `at ` prefix (e.g. node:test YAML `stack:` lines)
const BARE_FRAME = /^\s+[\w$.<>\[\]]+(?: \[as [\w$]+\])? \((?:[^()]|\([^()]*\))+:\d+:\d+\)\s*$/;
const PY_FRAME = /^\s*File "[^"]+", line \d+/;
const LIBRARY = /node_modules|node:internal|internal\/|site-packages|<anonymous>|<frozen |\/usr\/lib\/python/;

export const MAX_PROJECT_FRAMES = 3;
export const MAX_HINTS = 2;
const HINT = /^hint: /;

export function isFrame(line) {
  return NODE_FRAME.test(line) || BARE_FRAME.test(line) || PY_FRAME.test(line);
}
export const isLibraryFrame = (text) => LIBRARY.test(text);

// Normalised form of a message, for "same message" comparison across blocks.
// Only volatile numbers are masked (hex ids, timestamps, durations, long
// decimals, line:col), so messages differing in a meaningful number (an
// expected value, a count) stay distinct.
export function normalizeMessage(line) {
  return line
    .trim()
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{6,}\b/gi, 'H')
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?Z?/g, 'T')
    .replace(/\b\d{1,2}:\d{2}:\d{2}(\.\d+)?\b/g, 'T')
    .replace(/:\d+:\d+\b/g, ':N:N')
    .replace(/\b\d+(\.\d+)?\s?(ms|s|µs|ns)\b/g, 'Nms')
    .replace(/\b\d+\.\d{3,}\b/g, 'N');
}

// Collapse runs of identical lines into `<line> (×N)`.
export function collapseConsecutive(lines) {
  const out = [];
  for (let i = 0; i < lines.length; ) {
    let j = i + 1;
    while (j < lines.length && lines[j] === lines[i]) j++;
    const n = j - i;
    out.push(n > 1 ? `${lines[i]} (×${n})` : lines[i]);
    i = j;
  }
  return out;
}

export function mergeRanges(blocks) {
  const sorted = blocks.map((b) => ({ start: b.start, end: b.end })).sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  for (const b of sorted) {
    const prev = out[out.length - 1];
    if (prev && b.start <= prev.end + 1) prev.end = Math.max(prev.end, b.end);
    else out.push({ ...b });
  }
  return out;
}

// Markup dumps (Testing Library's "Ignored nodes … <body>", snapshot diffs of
// HTML) can run to hundreds of lines and crowd out the failing assertion.
// Colour remnants like `[36m` (ESC already removed upstream) are ignored.
const MARKUP = /^\s*(<\/?[\w.:-]+|\/?>|[\w:@.-]+=(["{]|$)|<!--)/;
const COLOUR_REMNANT = /\x1b?\[\d+(?:;\d+)*m/g;
export const MARKUP_MIN_RUN = 8;
const MARKUP_KEEP = 2;
const MARKUP_SIG_MAX = 400;
export const isMarkup = (line) => MARKUP.test(line.replace(COLOUR_REMNANT, ''));

// Linter tables pad every row to align the rule column (eslint stylish: often
// 100+ spaces). Only such rows are squeezed: code frames need their spacing
// for the `^`/`~~~` markers to point at the right column.
const LINT_ROW = /^\s+\d+:\d+\s+(error|warning)\s/;
export function squeezeColumns(line) {
  if (!LINT_ROW.test(line)) return line;
  const indent = /^\s*/.exec(line)[0];
  return indent + line.slice(indent.length).replace(/ {3,}/g, '  ').trimEnd();
}

// Build display items for lines[start..end], folding stack traces and markup dumps.
function itemsFor(lines, start, end, owner) {
  const items = [];
  let i = start;
  while (i <= end) {
    if (isMarkup(lines[i])) {
      let j = i;
      while (j + 1 <= end && (isMarkup(lines[j + 1]) || !lines[j + 1].trim() || /^\s+\S/.test(lines[j + 1]) && isMarkup(lines[Math.min(j + 2, end)]))) j++;
      if (j - i + 1 >= MARKUP_MIN_RUN) {
        for (let k = i; k < i + MARKUP_KEEP; k++) items.push({ text: lines[k], line: k + 1, owner: owner[k], kind: 'line' });
        // what a reader needs from a DOM dump is what rendered: text nodes and test ids
        const seenSig = new Set();
        const sig = [];
        for (let k = i + MARKUP_KEEP; k <= j; k++) {
          const t = lines[k].replace(COLOUR_REMNANT, '').trim();
          const id = /\bdata-test(?:id|-id)?=["']([^"']+)["']/.exec(t);
          const s = id ? `#${id[1]}` : t && !isMarkup(t) ? `"${t}"` : null;
          if (s && !seenSig.has(s)) { seenSig.add(s); sig.push(s); }
        }
        let sigText = '';
        for (const s of sig) {
          if (sigText.length + s.length > MARKUP_SIG_MAX) { sigText += ' …'; break; }
          sigText += (sigText ? ' ' : '') + s;
        }
        items.push({ text: `  (+${j - i + 1 - MARKUP_KEEP} lines of markup, L${i + MARKUP_KEEP + 1}-L${j + 1}${sigText ? `; rendered: ${sigText}` : ''})`, line: i + MARKUP_KEEP + 1, owner: owner[i], kind: 'fold' });
        i = j + 1;
        continue;
      }
    }
    if (HINT.test(lines[i])) {
      // git hint: runs are folded to their first two lines
      let j = i;
      while (j + 1 <= end && HINT.test(lines[j + 1])) j++;
      for (let k = i; k <= Math.min(j, i + MAX_HINTS - 1); k++) items.push({ text: lines[k], line: k + 1, owner: owner[k], kind: 'line' });
      if (j - i + 1 > MAX_HINTS) items.push({ text: `hint: (+${j - i + 1 - MAX_HINTS} lines)`, line: i + MAX_HINTS + 1, owner: owner[i], kind: 'fold' });
      i = j + 1;
      continue;
    }
    if (!isFrame(lines[i])) {
      items.push({ text: lines[i], line: i + 1, owner: owner[i], kind: 'line' });
      i++;
      continue;
    }
    // collect one trace: consecutive frames (a python frame owns its code line)
    const frames = [];
    while (i <= end && isFrame(lines[i])) {
      const f = { idx: [i], text: lines[i] };
      if (PY_FRAME.test(lines[i]) && i + 1 <= end && !isFrame(lines[i + 1]) && /^\s+\S/.test(lines[i + 1])) {
        f.idx.push(i + 1);
        i++;
      }
      frames.push(f);
      i++;
    }
    const project = frames.filter((f) => !isLibraryFrame(f.text));
    let keep = project.slice(0, MAX_PROJECT_FRAMES);
    if (!keep.length) keep = frames.slice(0, 1);
    const keepSet = new Set(keep);
    const hidden = frames.length - keep.length;
    for (const f of frames) {
      if (!keepSet.has(f)) continue;
      for (const k of f.idx) items.push({ text: lines[k], line: k + 1, owner: owner[k], kind: 'frame' });
    }
    if (hidden > 0) {
      const indent = /^\s*/.exec(frames[0].text)[0];
      items.push({ text: `${indent}(+${hidden} frames)`, line: frames[0].idx[0] + 1, owner: owner[frames[0].idx[0]], kind: 'fold' });
    }
  }
  return items;
}

const DEDUPE_MIN = 12;
const MAX_REFS = 3;

/**
 * Render selected blocks ({start,end} 0-based inclusive, possibly overlapping)
 * as `L<a>-L<b>:` blocks in log order. A line belongs to the earliest selected
 * block covering it; a message already shown by another block is dropped and
 * the first occurrence is annotated `(×N, also L…)`.
 */
export function renderBlocks(lines, blocks) {
  const sel = blocks.filter((b) => b.end >= b.start).slice().sort((a, b) => a.start - b.start || b.end - a.end);
  // tail lines are always shown verbatim: never removed as repeats
  const pinned = new Set();
  for (const b of sel) if (b.tail) for (let i = b.start; i <= b.end; i++) pinned.add(i + 1);
  const owner = {};
  sel.forEach((b, n) => {
    for (let i = b.start; i <= b.end; i++) if (!(i in owner)) owner[i] = n;
  });
  const ranges = mergeRanges(sel);
  const rendered = [];
  const seen = new Map(); // key -> {item, count, refs}
  for (const r of ranges) {
    const items = itemsFor(lines, r.start, r.end, owner);
    // consecutive identical lines
    const collapsed = [];
    for (const it of items) {
      const prev = collapsed[collapsed.length - 1];
      if (prev && prev.kind !== 'fold' && it.kind !== 'fold' && prev.text === it.text) prev.count++;
      else collapsed.push({ ...it, count: 1 });
    }
    // cross-block dedupe
    const kept = [];
    let removedRun = 0;
    const flushRemoved = () => {
      // a single repeated line is just dropped; a run gets a marker
      if (removedRun >= 2) kept.push({ text: `  (+${removedRun} repeated lines)`, kind: 'fold', count: 1 });
      removedRun = 0;
    };
    for (const it of collapsed) {
      if (it.kind !== 'fold' && !pinned.has(it.line) && it.text.trim().length >= DEDUPE_MIN) {
        const key = normalizeMessage(it.text);
        const first = seen.get(key);
        if (first && first.item.owner !== it.owner) {
          first.count += it.count;
          first.refs.push(it.line);
          removedRun++;
          continue;
        }
        if (!first) seen.set(key, { item: it, count: it.count, refs: [] });
      }
      flushRemoved();
      kept.push(it);
    }
    flushRemoved();
    if (kept.some((k) => k.kind !== 'fold')) rendered.push({ r, items: kept });
  }
  const parts = [];
  for (const { r, items } of rendered) {
    const out = [`L${r.start + 1}-L${r.end + 1}:`];
    for (const it of items) {
      let text = it.kind === 'fold' ? it.text : cutLine(squeezeColumns(it.text));
      const d = it.kind !== 'fold' && it.text.trim().length >= DEDUPE_MIN ? seen.get(normalizeMessage(it.text)) : null;
      if (d && d.item === it && d.refs.length) {
        const refs = d.refs.slice(0, MAX_REFS).map((n) => `L${n}`).join(',');
        text += ` (×${d.count}, also ${refs}${d.refs.length > MAX_REFS ? ',…' : ''})`;
      } else if (it.count > 1) {
        text += ` (×${it.count})`;
      }
      out.push(text);
    }
    parts.push(out.join('\n'));
  }
  return parts.join('\n\n');
}

export function formatRange(b) {
  return `L${b.start + 1}-L${b.end + 1}`;
}

export function droppedLine(dropped, maxRanges = 3) {
  const ranges = dropped.slice(0, maxRanges).map(formatRange).join(', ');
  return `… +${dropped.length} more blocks (${ranges}${dropped.length > maxRanges ? ', …' : ''}) — see log`;
}
