import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * A directory main whose package.json is broken: Node's `resolveMainPath` refuses it after the
 * `--require` modules, before the `--import` ones. What the path alone does not read (the found
 * file's own scope, `nested`), or a miss, its import reports after them: what a preload wrote counts
 * (`breaks`). A `package.json` that is a directory is none (`unread`). A `-r` module's wrapper of
 * `Module.runMain` changes none of it (`wrap`).
 */
const listen =
  "console.log('preload ran'); process.on('uncaughtException', (e) => console.log('listener got', e.code));";
const exit = "console.log('preload ran'); process.exitCode = 7;";
const preloads = [
  [],
  ['--import', './listen.mjs'],
  ['--import', './plain.mjs'],
  ['--import', './exit.mjs'],
  ['--import', './listen.cjs'],
  ['-r', './listen.cjs'],
  ['-r', './exit.cjs'],
  ['-r', './listen.cjs', '--import', './plain.mjs'],
];
const runs = [
  ...['bad', 'bad/', 'nested', 'nested/'].flatMap((dir) => preloads.map((pre) => [...pre, dir])),
  ...['scope/a.js', 'nameless', 'absent.js', 'good'].flatMap((main) => [
    ['--import', './listen.mjs', main],
    ['--import', './plain.mjs', main],
  ]),
  ['--import', './listen.mjs', 'token'],
  ['--import', './listen.mjs', 'unread'],
  ['--import', './break.mjs', 'breaks'],
  ...['bad', 'nested', 'remain'].map((dir) => [
    '-r',
    './wrap.cjs',
    '--import',
    dir === 'remain' ? './remain.mjs' : './listen.mjs',
    dir,
  ]),
  ...['bad', 'nested'].map((dir) => ['-r', './run-main.cjs', '--import', './quiet.mjs', dir]),
];

/** Backlog replaced-run-main-under-import: rifty looks for the main before the `runMain` that replaces Node's. */
const declared = [
  [
    '"bad"] undefined [0,null,"replaced <cwd>/bad\\n",[]]',
    `"bad"] undefined [1,null,"",["Error: Invalid package config <cwd>/bad/package.json.","  code: 'ERR_INVALID_PACKAGE_CONFIG'"]]`,
  ],
  ['"replaced <cwd>/nested\\n"', '"replaced <cwd>/nested/sub/app.js\\n"'],
] as const;

export default {
  kind: 'child-worker',
  nodeDeclared: (stdout) =>
    declared.reduce((text, [node, rifty]) => text.replace(node, () => rifty), stdout),
  expectedPhysicalWorkers: runs.length,
  cwd: '/project',
  setup: {
    files: {
      'project/listen.mjs': listen,
      'project/listen.cjs': listen,
      'project/exit.mjs': exit,
      'project/exit.cjs': exit,
      'project/plain.mjs': "console.log('preload ran');",
      'project/quiet.mjs': 'export {};',
      'project/break.mjs':
        "import fs from 'node:fs'; fs.writeFileSync('breaks/sub/package.json', '{'); console.log('preload ran');",
      'project/wrap.cjs':
        "const M = require('node:module'); const { runMain } = M; M.runMain = function (...args) { return runMain.apply(this, args); };",
      'project/remain.mjs':
        "import fs from 'node:fs'; fs.writeFileSync('remain/package.json', '{\"main\":\"./b.js\"}'); console.log('preload ran');",
      'project/run-main.cjs':
        "require('node:module').runMain = (main) => console.log('replaced', main);",
      'project/bad/package.json': '{',
      'project/bad/index.js': "console.log('index ran');",
      'project/nested/package.json': '{"main":"./sub/app.js"}',
      'project/nested/sub/package.json': '{',
      'project/nested/sub/app.js': "console.log('app ran');",
      'project/token/package.json': '{"main":"./app.js","exports":{"a":tru}}',
      'project/token/app.js': "console.log('app ran');",
      'project/unread/package.json/file': '',
      'project/breaks/package.json': '{"main":"./sub/app.js"}',
      'project/breaks/sub/package.json': '{}',
      'project/breaks/sub/app.js': "console.log('app ran');",
      'project/remain/package.json': '{"main":"./a.js"}',
      'project/remain/a.js': "console.log('a ran');",
      'project/remain/b.js': "console.log('b ran');",
      'project/scope/package.json': '{',
      'project/scope/a.js': "console.log('file ran');",
      'project/nameless/package.json': '{"name":"nameless"}',
      'project/good/package.json': '{"main":"./app.js"}',
      'project/good/app.js': "console.log('app ran');",
    },
  },
  code: `${RUN_NODE}
// Node's \`[ERR_X]\` label: backlog node-error-code-label.
const show = (text) => report(text).filter((l) => /Error\\b|^\\s+code:/.test(l)).map((l) => l.replace(/^(\\w+) \\[\\w+\\]:/, '$1:'));
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show }); })();`,
} satisfies ParityCase;
