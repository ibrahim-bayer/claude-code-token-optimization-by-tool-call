// Output cleaning: ANSI/VT stripping, carriage-return resolution, long-line cut.
// clean() keeps lines 1:1 with the raw output's lines (no collapsing), so the
// log written from it can be addressed by line number.

// CSI: ESC [ params intermediates final  (also the 8-bit C1 form \x9b)
// OSC: ESC ] ... (BEL | ESC \)            (also \x9d)
// DCS/SOS/PM/APC: ESC P|X|^|_ ... ESC \
// Single-char escapes: ESC followed by one char in @-Z \ ] ^ _ or charset designators ESC ( B etc.
const ANSI_RE = new RegExp(
  [
    '(?:\\x1b\\[|\\x9b)[0-?]*[ -/]*[@-~]', // CSI
    '(?:\\x1b\\]|\\x9d)[^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)?', // OSC
    '\\x1b[PX^_][^\\x1b]*(?:\\x1b\\\\)?', // DCS, SOS, PM, APC
    '\\x1b[()*+\\-./][\\x20-\\x7e]', // charset designation
    '\\x1b[\\x20-\\x2f]*[\\x30-\\x7e]', // other 2-char / nF escapes (ESC 7, ESC =, ESC c, ...)
    '\\x1b', // lone ESC at end of chunk
  ].join('|'),
  'g',
);

export function stripAnsi(text) {
  return text.replace(ANSI_RE, '');
}

// Keep only the text after the last bare \r on each line. \r\n is a newline.
export function resolveCR(text) {
  const lines = text.replace(/\r+\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const idx = line.lastIndexOf('\r');
    if (idx !== -1) {
      // A trailing bare \r (e.g. "progress 100%\r") leaves the last visible
      // text in place: take the segment after the last \r that has content.
      const segs = line.split('\r');
      let pick = '';
      for (let j = segs.length - 1; j >= 0; j--) {
        if (segs[j] !== '') { pick = segs[j]; break; }
      }
      lines[i] = pick;
    }
  }
  return lines.join('\n');
}

// Remove remaining C0 control chars other than \t and \n (BEL, backspace...).
function stripControls(text) {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

// GitLab CI job logs fold their steps with `section_start:<unix time>:<name>[opts]\r`
// and `section_end:…\r` markers. A marker that ends its line would survive
// resolveCR (the text before a trailing \r is kept), so remove markers first.
const CI_SECTION_RE = /section_(?:start|end):\d{9,}:[\w.-]+(?:\[[^\]\n]*\])?\r/g;

export function stripCiMarkers(text) {
  return text.replace(CI_SECTION_RE, '');
}

export function clean(text) {
  return stripControls(resolveCR(stripCiMarkers(stripAnsi(text))));
}

// Last n lines of a text or a line array.
export function tailLines(textOrLines, n) {
  const lines = typeof textOrLines === 'string' ? toLines(textOrLines) : textOrLines;
  return n > 0 ? lines.slice(-n) : [];
}

// At most max lines: the first max-1 and one `more(k)` line for the k left out.
export function headLines(lines, max, more = (k) => `… ${k} more lines`) {
  if (lines.length <= max) return lines;
  const keep = Math.max(0, max - 1);
  return [...lines.slice(0, keep), more(lines.length - keep)];
}

export const MAX_LINE = 400;

// Long-line cut. Applied when rendering an extract, never to the log, so the
// log keeps the complete output.
export function cutLine(line, max = MAX_LINE) {
  if (line.length <= max) return line;
  return `${line.slice(0, max)}…(+${line.length - max} chars)`;
}

// Split text into log lines. A trailing newline terminates the last line and
// does not start a new one, so lines[N-1] is what `sed -n Np <log>` prints.
export function toLines(text) {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}
