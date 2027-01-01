// The three checkers the repros compare; each answers 'red' | 'green' for a file with an empty input list.
// Run from the repo root of a checkout whose checker has no fix (main).
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ROOT = process.cwd();
const CHECKER = 'tools/checks/third-party-notices.mjs';
/** Head of t3/g06-kept-aside; `git fetch origin t3/g06-kept-aside` if git does not know it. */
const ATTEMPT = '3fc9dbcff536ddbfcfb8628940fabafe33f9b548';

/** esbuild as tsup (0.27.7) and the direct builds (0.28.0) use it. */
export function esbuildAt(version) {
  const dir = realpathSync(
    join(ROOT, `node_modules/.pnpm/esbuild@${version}/node_modules/esbuild`),
  );
  const require = createRequire(join(dir, 'package.json'));
  const bin = require.resolve(`@esbuild/${process.platform}-${process.arch}/bin/esbuild`);
  // The helpers' source is embedded in the binary; `__require` is written by the linker.
  const names = readFileSync(bin, 'latin1').matchAll(/var (__\w+) = /g);
  return { esbuild: require(dir), names: [...new Set([...names].map((m) => m[1])), '__require'] };
}

async function load(source) {
  const dir = mkdtempSync(join(tmpdir(), 'notices-'));
  mkdirSync(join(dir, 'tools/checks'), { recursive: true });
  symlinkSync(join(ROOT, 'tools/publishing'), join(dir, 'tools/publishing'));
  const file = join(dir, CHECKER);
  writeFileSync(file, source);
  const { checkPackage } = await import(pathToFileURL(file).href);
  return (text) =>
    checkPackage({
      root: ROOT,
      dir: 'pkg',
      name: 'pkg',
      packed: ['dist/b.js'],
      read: () => text,
      inputs: { 'dist/b.js': [] },
      manifest: { npm: {}, generated: {}, firstParty: [] },
    }).violations.some((v) => v.endsWith('has code and an empty input list'))
      ? 'red'
      : 'green';
}

const attemptSource = execFileSync('git', ['show', `${ATTEMPT}:${CHECKER}`], { encoding: 'utf8' });
const rule = '/^__\\w+\\s*=/u.test(d)';
if (!attemptSource.includes(rule)) throw new Error(`no ${rule} in the attempt`);
const { names } = esbuildAt('0.28.0');

export const checkers = {
  main: await load(readFileSync(join(ROOT, CHECKER), 'utf8')),
  attempt: await load(attemptSource),
  // The untried route: the attempt with esbuild's helper names (a digit suffix allowed) for `__\w+`.
  names: await load(
    attemptSource.replace(rule, () => `/^(?:${names.join('|')})\\d*\\s*=/u.test(d)`),
  ),
};
export const verdicts = (text) =>
  Object.entries(checkers)
    .map(([k, judge]) => `${k}=${judge(text)}`.padEnd(14))
    .join('');
