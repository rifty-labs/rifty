/**
 * Seeded random trees (dot names, links to files, directories, a parent and nothing) and
 * random patterns with `exclude`, `cwd`, `withFileTypes` and `followSymlinks`; every result in its order.
 */
export const globRandomProgram = (seed: number, trees: number, globs: number): string => `
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
let state = ${seed};
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (list) => list[Math.floor(random() * list.length)];
const chance = (p) => random() < p;
const DIRS = ['a', 'b', 'src', '.d', 'lib'];
const FILES = ['a.js', 'b.ts', 'c.js', '.env', 'x1', 'x2', 'B.JS', 'a b', '[z]', 'é.js'];
fs.mkdirSync('shared/lib', { recursive: true });
for (const file of ['a.js', 'lib/b.ts', '.env']) fs.writeFileSync('shared/' + file, '');
function plant(dir, depth, links) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of FILES) if (chance(0.35)) fs.writeFileSync(path.join(dir, name), '');
  for (const name of DIRS) {
    const at = path.join(dir, name);
    if (depth < 2 && chance(0.45)) plant(at, depth + 1, links);
    else if (chance(0.15)) fs.symlinkSync(pick(links), at);
  }
}
const SEGMENTS = ['**', '**', '**', '**', '*', '*', '*', '*.js', '*.{js,ts}', 'x{1..3}', '?.js', '[ab].*', '[!a]*',
  '@(a|src)', '!(a)', '+(a|b).js', '.*', '.', '..', 'a', 'src', 'b', '.d', 'gone', '{a,b,src}', '*(x)[0-9]',
  '[[:alpha:]]*', '\\\\[z\\\\]', 'A.js', '{a,.d}', '*b*', '?(.)*', '{src,lib}/{a,**}', ''];
const pattern = () => {
  let text = pick(SEGMENTS);
  for (let n = Math.floor(random() * 3); n > 0; n--) text += '/' + pick(SEGMENTS);
  return text === '' || text[0] === '/' ? '**/*' : text;
};
const entry = (e) => typeof e === 'string' ? e : e === null ? null
  : [e.name, path.relative(path.resolve('.'), e.parentPath), e.isFile(), e.isDirectory(), e.isSymbolicLink()].join(':');
const outcome = (run) => {
  try { return run().map(entry); } catch (error) { return [error.name, error.code, error.message]; }
};
(async () => {
  for (let t = 0; t < ${trees}; t++) {
    const root = 'w/w/w/tree' + t; // '../../..' stays inside
    plant(root, 0, ['..', '.', '../src', 'a', 'a.js', 'gone', path.resolve('shared')]);
    for (let g = 0; g < ${globs}; g++) {
      const patterns = chance(0.2) ? [pattern(), pattern()] : pattern();
      const options = { cwd: chance(0.2) ? pathToFileURL(root) : chance(0.2) ? path.resolve(root) : chance(0.1) ? root + '/a' : root };
      const shown = [patterns];
      if (chance(0.3)) options.exclude = shown[1] = [pattern()];
      else if (chance(0.2)) {
        const banned = shown[1] = pick([...DIRS, ...FILES]);
        options.exclude = (e) => (typeof e === 'string' ? e : e.name) === banned;
      }
      if (chance(0.3)) options.withFileTypes = shown[2] = true;
      if (chance(0.3)) options.followSymlinks = shown[3] = true;
      const sync = outcome(() => fs.globSync(patterns, options));
      console.log(root, JSON.stringify(shown), JSON.stringify(sync));
      if (g % 12 === 0) {
        const found = [];
        try { for await (const e of fs.promises.glob(patterns, options)) found.push(e); } catch (error) { found.push(error.message); }
        console.log('  promises', JSON.stringify(found.map(entry)));
      }
    }
  }
})();
`;
