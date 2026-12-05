// Parser registry and selection.
import tap from './tap.mjs';
import jestVitest from './jest-vitest.mjs';
import playwright from './playwright.mjs';
import tsc from './tsc.mjs';
import eslint from './eslint.mjs';
import nextjsBuild from './nextjs-build.mjs';
import python from './python.mjs';
import go from './go.mjs';
import rust from './rust.mjs';
import npmPnpm from './npm-pnpm.mjs';
import docker from './docker.mjs';
import git from './git.mjs';
import prettier from './prettier.mjs';
import generic from './generic.mjs';

export const PARSERS = [tap, jestVitest, playwright, tsc, eslint, nextjsBuild, python, go, rust, npmPnpm, docker, git, prettier];
export { generic, npmPnpm };

const MIN_SCORE = 0.5;
const TIE = 0.05;

/**
 * Score every parser on the output content. The highest score >= 0.5 wins;
 * the command only breaks near-ties. Returns { winner, scores } where winner
 * may be null (generic).
 */
export function pickParser(lines, command = '') {
  const scores = PARSERS.map((p) => ({ parser: p, score: p.detect(lines) || 0 }));
  const eligible = scores.filter((s) => s.score >= MIN_SCORE).sort((a, b) => b.score - a.score);
  if (!eligible.length) return { winner: null, scores };
  const top = eligible[0].score;
  const tied = eligible.filter((s) => top - s.score <= TIE);
  const hinted = tied.find((s) => s.parser.hint && s.parser.hint.test(command));
  return { winner: (hinted || tied[0]).parser, scores };
}
