// Fallback: error-regex hits with -2/+5 lines of context, merged.

const HIT = [
  /\berror\b/i,
  /ERR!/,
  /\bfatal\b/i,
  /\bpanic\b/i,
  /Exception/,
  /Traceback/,
  /\bFAIL(ED)?\b/,
  /[✕✗✘×]/,
  /AssertionError/,
  /^\s*not ok\b/,
  /Cannot find/i,
  /No such file/i,
  /command not found/i,
  /Permission denied/i,
  /ENOENT/,
  /EACCES/,
  /ECONNREFUSED/,
  /timed out/i,
  /exit(ed)? (with )?code [1-9]/i,
];

const NEGATIVE = [
  /\b0 errors?\b/i,
  /\bno errors?\b/i,
  /warning/i,
  /deprecat/i,
  /hydration/i,
  /--error/,
];

// `errorCode` / `ErrorCode` identifiers in source-looking lines.
const ERROR_CODE_IDENT = /[eE]rrorCodes?\b|\b\w+[eE]rrorCode\w*/;
const SOURCE_LOOKING = /[;{}=]|^\s*\d+\s*[|│]|^\s*(const|let|var|import|export|return|if|case)\b/;
// `error.ts` etc. file names in listings.
const ERROR_FILE = /\b[\w.-]*error\.(?:ts|js|tsx|jsx|mjs|cjs)\b/gi;

export function isHit(line) {
  if (line.length > 4000) line = line.slice(0, 4000);
  for (const re of NEGATIVE) if (re.test(line)) return false;
  if (ERROR_CODE_IDENT.test(line) && SOURCE_LOOKING.test(line)) return false;
  let probe = line;
  if (ERROR_FILE.test(line)) {
    ERROR_FILE.lastIndex = 0;
    probe = line.replace(ERROR_FILE, '');
  }
  ERROR_FILE.lastIndex = 0;
  for (const re of HIT) if (re.test(probe)) return true;
  return false;
}

export default {
  name: 'generic',
  detect() {
    return 0.1;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      if (!isHit(lines[i])) continue;
      const start = Math.max(0, i - 2);
      const end = Math.min(lines.length - 1, i + 5);
      const prev = out[out.length - 1];
      if (prev && start <= prev.end + 1) prev.end = Math.max(prev.end, end);
      else out.push({ start, end, priority: 0, hit: i });
    }
    return out;
  },
};
