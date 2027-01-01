// usage: tsx probe.mts <rifty tree> <missing|replaced|uncalled|beside> <out.json> : `node … <main>` in a kernel-Worker child and in Node
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [root, group, out] = process.argv.slice(2);
const at = (path: string) => import(pathToFileURL(`${root}/tools/node-parity-runner/${path}`).href);
const { runCase } = await at('src/run-case.ts');
const { RUN_NODE } = await at('cases/child_process/node-command-line-program.ts');

const M = "const M = require('node:module'); ";
const other = "require('node:path').resolve('alt.js')";
const listen =
  "console.log('pre'); process.on('uncaughtException', (e) => console.log('listener got', e.code));";
// What a `-r` module replaces.
const replaced: Record<string, string> = {
  rmalt: `${M}const o = M.runMain; M.runMain = () => o(${other});`,
  rmassign: `${M}const o = M.runMain; M.runMain = () => { process.argv[1] = ${other}; o(); };`,
  fpcatch: `${M}const o = M._findPath; M._findPath = function (...a) { try { return o.apply(this, a); } catch { return false; } };`,
  fpfalse: `${M}M._findPath = () => false;`,
  fpwrap: `${M}const o = M._findPath; M._findPath = function (...a) { return o.apply(this, a); };`,
  rfwrap: `${M}const o = M._resolveFilename; M._resolveFilename = function (...a) { return o.apply(this, a); };`,
  ldwrap: `${M}const o = M._load; M._load = function (...a) { return o.apply(this, a); };`,
  nosyntax: 'globalThis.SyntaxError = undefined;',
  anyerr: 'globalThis.SyntaxError = Error;',
};
const files: Record<string, string> = {
  'pre.mjs': "console.log('pre');",
  'quiet.mjs': 'export {};',
  'listen.mjs': listen,
  'listen.cjs': listen,
  'none.cjs': `${M}M.runMain = (main) => console.log('replaced', main);`,
  'alt.js': "console.log('alt');",
  'bad/package.json': '{',
  'token/package.json': '{"main":"./a.js","exports":{"a":tru}}',
  'token/a.js': '',
  'nested/package.json': '{"main":"./s/a.js"}',
  'nested/s/package.json': '{',
  'nested/s/a.js': '',
  'scope/package.json': '{',
  'scope/a.js': '',
  'good/package.json': '{"main":"./a.js"}',
  'good/a.js': "console.log('good');",
  'nomain/package.json': '{"main":"./missing.js"}',
  'withindex/package.json': '{"main":"./missing.js"}',
  'withindex/index.js': "console.log('index');",
  'packagedir/package.json/file': '',
  'packagedir/index.js': "console.log('index');",
  'colon/package.json': '{"main":"./a.js","exports":{"a" 1}}',
  'colon/a.js': '',
  'req.cjs':
    "try { require('./nomain'); } catch (e) { console.log(e.code, e.message, e.path, e.requestPath); }",
  'reqindex.cjs': "require('./withindex');",
};
for (const [name, source] of Object.entries(replaced)) files[`${name}.cjs`] = source;
const groups: Record<string, string[][]> = {
  missing: [
    ...['nomain', './nomain/'].flatMap((dir) => [
      [dir],
      ['--import', './listen.mjs', dir],
      ['--import', './pre.mjs', dir],
      ['-r', './listen.cjs', dir],
      ['-r', './listen.cjs', '--import', './pre.mjs', dir],
    ]),
    ['req.cjs'],
    ['withindex'],
    ['--import', './pre.mjs', 'withindex'],
    ['reqindex.cjs'],
  ],
  replaced: Object.keys(replaced).flatMap((name) =>
    ['bad', 'token', 'nested', 'good', 'absent.js'].map((main) => [
      '-r',
      `./${name}.cjs`,
      '--import',
      './pre.mjs',
      main,
    ]),
  ),
  beside: ['packagedir', 'colon'].flatMap((dir) => [[dir], ['--import', './pre.mjs', dir]]),
  uncalled: ['bad', 'token', 'nested', 'scope/a', 'good'].map((main) => [
    '-r',
    './none.cjs',
    '--import',
    './quiet.mjs',
    main,
  ]),
};
const runs = groups[group as string] as string[][];
const result = await runCase('/probe.case.ts', {
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  cwd: '/project',
  setup: {
    files: Object.fromEntries(Object.entries(files).map(([k, v]) => [`project/${k}`, v])),
  },
  code: `${RUN_NODE}
const show = (text) => report(text).map((l) => l.replace(/^(\\w+) \\[\\w+\\]:/, '$1:'));
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show }); })();`,
});
const lines = (text: string) => text.split('\n').filter((line) => line !== '');
writeFileSync(
  out as string,
  JSON.stringify({ node: lines(result.nodeStdout), rifty: lines(result.riftyStdout) }, null, 1),
);
process.exit();
