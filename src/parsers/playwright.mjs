// Playwright test runner (list/line reporters and the failure details).
import { isBlank } from './util.mjs';

const CROSS = /^\s*✘\s/;
// `[project] › ` is absent without named projects, and a name may hold spaces,
// so a test is recognised by its `file:line:col › ` location.
const LOCATION = String.raw`(?:\[[^\]]+\] › )?\S+\.[cm]?[jt]sx?:\d+:\d+ › `;
const DETAIL = new RegExp(String.raw`^\s*\d+\) ` + LOCATION);
const LISTED = new RegExp(String.raw`^\s+` + LOCATION);
const SUMMARY = /^\s*\d+ (failed|passed|flaky|skipped|did not run|interrupted)\b/;

export default {
  name: 'playwright',
  hint: /\bplaywright\b/,
  detect(lines) {
    let cross = 0;
    let detail = 0;
    let failedSummary = false;
    let project = false;
    let expectErr = false;
    for (const l of lines) {
      if (CROSS.test(l)) cross++;
      if (DETAIL.test(l)) detail++;
      if (/^\s*\d+ failed\b/.test(l)) failedSummary = true;
      if (/\[(chromium|firefox|webkit)\]/.test(l)) project = true;
      if (/Error: expect\(/.test(l)) expectErr = true;
    }
    let s = 0;
    if (failedSummary && project) s = 0.9;
    if (detail) s = Math.max(s, 0.9);
    if (cross && project) s = Math.max(s, 0.8);
    else if (cross) s = Math.max(s, 0.5);
    if (expectErr && (project || cross)) s = Math.max(s, 0.85);
    return s;
  },
  blocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (CROSS.test(l)) {
        out.push({ start: i, end: i, priority: 1 });
      } else if (DETAIL.test(l)) {
        let j = i + 1;
        while (j < lines.length && !DETAIL.test(lines[j]) && !SUMMARY.test(lines[j]) && !(isBlank(lines[j]) && isBlank(lines[j + 1]) && isBlank(lines[j + 2]))) j++;
        let end = j - 1;
        while (end > i && isBlank(lines[end])) end--;
        out.push({ start: i, end, priority: 1 });
        i = end;
      } else if (SUMMARY.test(l)) {
        // the summary line plus the indented list of failing tests under it
        let j = i + 1;
        while (j < lines.length && LISTED.test(lines[j])) j++;
        out.push({ start: i, end: j - 1, priority: 2 });
        i = j - 1;
      }
    }
    return out;
  },
};
