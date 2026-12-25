import type { ParityCase } from '../../src/types.ts';

/** `path.matchesGlob`, POSIX and `win32`: every pattern against every path, then what it refuses. */
const c: ParityCase = {
  code: `
const path = require('node:path');
const paths = ['a.js', 'a/b.js', './a/b.js', '/a/b.js', 'a/b/c/d.ts', '.env', 'a/.git/config', 'a//b.js', 'a/', 'A.JS', 'x10',
  'a\\\\b.js', 'C:\\\\a\\\\b.js', 'foo bar', '[z]', 'é.js', '', '.', '..', 'a/../b.js', '#a', '!a'];
const patterns = ['*', '**', '**/*.js', '*.js', 'a/*', 'a/**', './**', '**/', '*.{js,ts}', 'x{1..10}', '[ab].js', '[!a]*', '[^a]*',
  '@(a|b)/**', '!(a)', '!a', '#a', '+([a-z]).js', '?(.)env', '.*', '**/.*', '**/.*/**', '[[:alpha:]]*', '[[:digit:][:alpha:]]*',
  'a\\\\*', 'C:/**', 'C:\\\\a\\\\*', '\\\\[z\\\\]', '[', '{a', 'a.JS', '', '/', 'a/**/d.ts', 'a/**/**/*.ts', '*/../b.js', '**/b.js/', '{,a/}b.js', '???', '*(a|b)*'];
for (const [name, api] of [['posix', path], ['win32', path.win32]])
  for (const pattern of patterns)
    console.log(name, JSON.stringify(pattern), paths.filter((p) => api.matchesGlob(p, pattern)).join(' | '));
console.log(path.matchesGlob.name, path.matchesGlob.length, path.posix.matchesGlob('a', '*'), require('path/posix').matchesGlob === path.posix.matchesGlob);
for (const args of [[], ['a'], [5, 'a'], ['a', null], ['a', 'x'.repeat(65537)]])
  for (const api of [path, path.win32])
    try { console.log(api.matchesGlob(...args)); } catch (e) { console.log(e.name, e.code, e.message); }
`,
};

export default c;
