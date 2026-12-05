// Fixture loader. A line `@@NOISE <count> <template>@@` expands to <count>
// copies of <template>, where `\n` is a newline, `{i}` the 1-based copy index
// and `{n}` is i + 1 (handy for test numbering after a first test).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

export function expand(text) {
  return text.replace(/^@@NOISE (\d+) (.*)@@$/gm, (_, count, tpl) => {
    const out = [];
    for (let i = 1; i <= Number(count); i++) {
      out.push(tpl.replace(/\\n/g, '\n').replace(/\{i\}/g, String(i)).replace(/\{n\}/g, String(i + 1)));
    }
    return out.join('\n');
  });
}

export function fixture(name) {
  return expand(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
}

export function fixtureNames() {
  return fs
    .readdirSync(FIXTURES)
    .filter((n) => n.endsWith('.txt'))
    .sort();
}

export const CORPUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'corpus-dev.jsonl');
