#!/usr/bin/env node
// Replay fixtures/corpus-dev.jsonl failures through extract() and report how
// many of the identifiers the agent went on to cite survive in the extract.
//
//   node scripts/replay.mjs [corpus.jsonl] [--budget N] [--json] [--show ID]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extract, bodyOf, DEFAULT_BUDGET, SHORT_MAX_LINES } from '../src/extract.mjs';
import { toLines } from '../src/clean.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i === -1 ? def : args[i + 1];
};
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && args[i - 1] !== '--json'));
const corpusPath = positional[0] || path.join(here, '..', 'fixtures', 'corpus-dev.jsonl');
const budget = Number(opt('--budget', DEFAULT_BUDGET));
const showId = opt('--show', null);
const asJson = args.includes('--json');

const TOKEN_RE = /[A-Za-z_@][\w@.\/:-]*\w/g;
const TS_RE = /\bTS\d{4}\b/g;
const STOP_SHARE = 0.02;

export function tokensOf(text) {
  const set = new Set();
  for (const m of text.matchAll(TOKEN_RE)) if (m[0].length >= 6) set.add(m[0]);
  for (const m of text.matchAll(TS_RE)) set.add(m[0]);
  return set;
}

export function loadCorpus(p) {
  return fs
    .readFileSync(p, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

export function replay(records, { budgetChars = DEFAULT_BUDGET } = {}) {
  // stop list: tokens present in more than 2% of all corpus outputs
  const df = new Map();
  for (const r of records) for (const t of tokensOf(r.output || '')) df.set(t, (df.get(t) || 0) + 1);
  const maxDf = STOP_SHARE * records.length;

  const buckets = { short: [], long: [] };
  for (const r of records) {
    if (r.exit === 0) continue;
    const output = r.output || '';
    const command = r.command || '';
    const next = r.next || '';
    const out = extract(output, { exitCode: r.exit, command, logPath: '/tmp/x.log', budgetChars });
    const body = bodyOf(out);
    const cited = [...tokensOf(output)].filter((t) => next.includes(t) && !command.includes(t) && df.get(t) <= maxDf);
    const missing = cited.filter((t) => !out.includes(t));
    const nLines = toLines(output).length;
    const rec = {
      id: r.id,
      lines: nLines,
      cited: cited.length,
      found: cited.length - missing.length,
      missing,
      charsIn: output.length,
      charsOut: out.length,
      bodyChars: body.length,
      ratio: body.length / budgetChars,
      profile: /profile=(\S+)/.exec(out)?.[1],
      out,
    };
    (nLines <= SHORT_MAX_LINES ? buckets.short : buckets.long).push(rec);
  }

  const summary = {};
  for (const [name, recs] of Object.entries(buckets)) {
    const cited = recs.reduce((s, r) => s + r.cited, 0);
    const found = recs.reduce((s, r) => s + r.found, 0);
    const withCited = recs.filter((r) => r.cited > 0);
    const worst = withCited
      .map((r) => ({ id: r.id, recall: r.found / r.cited, cited: r.cited, profile: r.profile, missing: r.missing }))
      .sort((a, b) => a.recall - b.recall || b.missing.length - a.missing.length)
      .slice(0, 10);
    const profiles = {};
    for (const r of recs) profiles[r.profile] = (profiles[r.profile] || 0) + 1;
    summary[name] = {
      records: recs.length,
      withCited: withCited.length,
      citedIdentifiers: cited,
      recall: cited ? found / cited : 1,
      avgCharsIn: recs.length ? Math.round(recs.reduce((s, r) => s + r.charsIn, 0) / recs.length) : 0,
      avgCharsOut: recs.length ? Math.round(recs.reduce((s, r) => s + r.charsOut, 0) / recs.length) : 0,
      maxBudgetRatio: recs.reduce((m, r) => Math.max(m, r.ratio), 0),
      overBudget: recs.filter((r) => r.bodyChars > budgetChars).length,
      profiles,
      worst,
    };
  }
  return { summary, buckets };
}

function fmt(n, d = 3) {
  return Number(n).toFixed(d);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const records = loadCorpus(corpusPath);
  const { summary, buckets } = replay(records, { budgetChars: budget });
  if (showId) {
    const r = [...buckets.short, ...buckets.long].find((x) => x.id === showId);
    if (!r) console.log('not found');
    else console.log(r.out + '\n\n--- missing: ' + JSON.stringify(r.missing));
    process.exit(0);
  }
  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`corpus: ${records.length} records, budget ${budget} chars`);
    for (const [name, s] of Object.entries(summary)) {
      console.log(`\n== ${name} (${name === 'short' ? `<= ${SHORT_MAX_LINES}` : `> ${SHORT_MAX_LINES}`} lines)`);
      console.log(`records:               ${s.records}`);
      console.log(`with cited identifier: ${s.withCited}  (${s.citedIdentifiers} identifiers)`);
      console.log(`micro recall:          ${fmt(s.recall)}`);
      console.log(`avg chars in -> out:   ${s.avgCharsIn} -> ${s.avgCharsOut}`);
      console.log(`max out/budget ratio:  ${fmt(s.maxBudgetRatio)}  (over budget: ${s.overBudget})`);
      console.log(`profiles:              ${Object.entries(s.profiles).map(([k, v]) => `${k}=${v}`).join(' ')}`);
      console.log('worst 10:');
      for (const w of s.worst) {
        const miss = w.missing.slice(0, 6).join(' ');
        console.log(`  ${w.id}  recall=${fmt(w.recall, 2)} (${w.cited} cited, ${w.profile})  missing: ${miss}${w.missing.length > 6 ? ` …+${w.missing.length - 6}` : ''}`);
      }
    }
    const L = summary.long;
    const ok = L.recall >= 0.95 && summary.long.overBudget === 0 && summary.short.overBudget === 0;
    console.log(`\nacceptance: long recall ${fmt(L.recall)} >= 0.95, budget never exceeded -> ${ok ? 'PASS' : 'FAIL'}`);
    process.exitCode = ok ? 0 : 1;
  }
}
