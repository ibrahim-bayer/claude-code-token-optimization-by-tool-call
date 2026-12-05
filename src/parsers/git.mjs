// git porcelain errors: fatal:, error:, merge conflicts, rejected pushes.

const LINE = /^fatal:|^error:|CONFLICT \(|^Automatic merge failed|! \[rejected\]|! \[remote rejected\]|^\s*Merge conflict in |^Could not apply |^Rebasing .*\bconflict|^Your local changes to the following files would be overwritten|^Please commit your changes/;
const STRONG = /^fatal:|CONFLICT \(|! \[(remote )?rejected\]|^Automatic merge failed|^Could not apply /;
const HINT = /^hint:/;

export default {
  name: 'git',
  hint: /\bgit\b/,
  // hint: lines beyond the two kept per run are noise
  noise: (l) => HINT.test(l),
  detect(lines) {
    let s = 0;
    for (const l of lines) {
      if (STRONG.test(l)) s = Math.max(s, 0.8);
      else if (/^error: /.test(l)) s = Math.max(s, 0.5);
      else if (HINT.test(l)) s = Math.max(s, 0.45);
    }
    return s;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (HINT.test(l)) {
        // fold a run of hint: lines to its first two
        let j = i;
        while (j + 1 < lines.length && HINT.test(lines[j + 1])) j++;
        out.push({ start: i, end: Math.min(j, i + 1), priority: 0.5 });
        i = j;
        continue;
      }
      if (/^\s+\S/.test(l)) {
        // indented continuation (file lists) directly under an error/fatal line
        const prev = out[out.length - 1];
        if (prev && prev.end === i - 1 && prev.priority === 1 && i - prev.start < 12) prev.end = i;
        continue;
      }
      if (LINE.test(l)) {
        const prev = out[out.length - 1];
        if (prev && prev.end >= i - 1 && prev.priority === 1) prev.end = i;
        else out.push({ start: i, end: i, priority: 1 });
      }
    }
    return out;
  },
};
