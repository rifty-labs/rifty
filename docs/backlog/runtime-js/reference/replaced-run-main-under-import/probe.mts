import { writeFileSync } from 'node:fs';
// usage: tsx probe-runmain.mts <checkout> <out.json> : a `-r` module replaces Module.runMain, by kind, with --import
import { pathToFileURL } from 'node:url';
const [root, out] = process.argv.slice(2);
const { runCase } = await import(
  pathToFileURL(`${root}/tools/node-parity-runner/src/run-case.ts`).href
);
const { RUN_NODE } = await import(
  pathToFileURL(`${root}/tools/node-parity-runner/cases/child_process/node-command-line-program.ts`)
    .href
);
const app = (t: string) =>
  `console.log('${t}', typeof module, process.argv[1].replace(process.cwd(), ''));`;
const files: Record<string, string> = {
  'none.cjs':
    "const M = require('module'); M.runMain = (a) => console.log('replaced', a.replace(process.cwd(), ''));",
  'wrap.cjs':
    "const M = require('module'); const o = M.runMain; M.runMain = function (...a) { console.log('wrap', a[0].replace(process.cwd(), '')); return o.apply(this, a); };",
  'silent.cjs':
    "const M = require('module'); const o = M.runMain; M.runMain = function (...a) { return o.apply(this, a); };",
  'load.cjs':
    "const M = require('module'); M.runMain = () => M._load(process.argv[1], null, true);",
  'loud.mjs': "console.log('pre');",
  'quiet.mjs': 'export {};',
  'bad/package.json': '{',
  'bad/index.js': app('idx'),
  'nested/package.json': '{"main":"./sub/app.js"}',
  'nested/sub/package.json': '{',
  'nested/sub/app.js': app('sub'),
  'good/package.json': '{"main":"./app.js"}',
  'good/app.js': app('good'),
  'f.js': app('f'),
  'm.mjs': app('m'),
};
const links: Record<string, string> = {};
const runs: string[][] = [];
for (const k of ['none', 'silent', 'wrap', 'load'])
  for (const p of ['loud', 'quiet'])
    for (const m of ['bad', 'nested', 'good', 'f.js', 'm.mjs', 'absent.js'])
      if (!(k === 'wrap' && p === 'quiet'))
        runs.push(['-r', `./${k}.cjs`, '--import', `./${p}.mjs`, m]);
const M: [string, string, string][] = [
  ['relink', 'l.js', "fs.unlinkSync(D + '/l.js'); fs.symlinkSync('b.js', D + '/l.js')"],
  ['unlink', 'l.js', "fs.unlinkSync(D + '/l.js')"],
  ['shadow', 'a', "fs.writeFileSync(D + '/a', \"console.log('shadow')\")"],
  ['setmain', '', 'fs.writeFileSync(D + \'/package.json\', \'{"main":"./b.js"}\')'],
  ['breakdir', '', "fs.writeFileSync(D + '/package.json', '{')"],
  ['rmdir', '', "fs.unlinkSync(D + '/package.json')"],
];
for (const [n, m, body] of M) {
  files[`${n}/package.json`] = '{"main":"./a.js"}';
  files[`${n}/a.js`] = app('a');
  files[`${n}/b.js`] = app('b');
  links[`${n}/l.js`] = 'a.js';
  files[`${n}.mjs`] = `import fs from 'node:fs'; const D = './${n}'; ${body}; console.log('pre');`;
  runs.push(['-r', './silent.cjs', '--import', `./${n}.mjs`, m ? `${n}/${m}` : n]);
}
const at = (o: Record<string, string>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [`project/${k}`, v]));
const r = await runCase('/probe.case.ts', {
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  cwd: '/project',
  setup: { files: at(files), links: at(links) },
  code: `${RUN_NODE}
const show = (text) => report(text).map((l) => l.replace(/^(\\w+) \\[\\w+\\]:/, '$1:'));
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show }); })();`,
});
writeFileSync(
  out,
  JSON.stringify(
    { node: r.nodeStdout.split('\n'), rifty: r.riftyStdout.split('\n'), error: r.error },
    null,
    1,
  ),
);
console.log('rows', runs.length, 'error', r.error);
process.exit();
