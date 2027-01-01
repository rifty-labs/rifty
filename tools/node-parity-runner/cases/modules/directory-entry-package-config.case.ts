import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * A directory main whose package.json is broken, beside `--import`: Node's `resolveMainPath` refuses it
 * after the `--require` modules, before the `--import` ones. What the path alone does not read (the
 * found file's own scope, `nested`), or a miss, its import reports after them. rifty runs the
 * preloads first and gives another error: the declared rows, backlog `directory-main-before-preloads`.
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
const wrapped = ['-r', './wrap.cjs', '--import', './listen.mjs'];
const broken = ['bad', 'bad/', 'nested', 'nested/'].flatMap((dir) =>
  preloads.map((pre) => [...pre, dir]),
);
broken.push([...wrapped, 'bad'], [...wrapped, 'nested']);
const token = ['--import', './listen.mjs', 'token'];
const breaks = ['--import', './break.mjs', 'breaks'];
const runs = [
  ...broken,
  token,
  breaks,
  ...['scope/a.js', 'nameless', 'absent.js', 'good'].flatMap((main) => [
    ['--import', './listen.mjs', main],
    ['--import', './plain.mjs', main],
  ]),
  ['--import', './listen.mjs', 'unread'],
  ['-r', './wrap.cjs', '--import', './remain.mjs', 'remain'],
  ...['bad', 'nested'].map((dir) => ['-r', './run-main.cjs', '--import', './quiet.mjs', dir]),
];

type Result = [exit: number, signal: null, stdout: string, stderr: string[]];
const ran = 'preload ran\n';
const refused = (dir: string) => [
  `Error: Invalid package config <cwd>/${dir}/package.json.`,
  "  code: 'ERR_INVALID_PACKAGE_CONFIG'",
];
/** Each declared row in Node and in rifty: a row that leaves either reds the case. */
const declared: [args: string[], node: Result, rifty: Result][] = broken
  .filter((args) => args.includes('--import'))
  .map((args) => {
    const dir = (args.at(-1) as string).replace('/', '');
    const before = args.includes('./listen.cjs') && args.includes('-r') ? ran : '';
    const heard = before !== '' || args.some((arg) => arg.startsWith('./listen'));
    const end = (stdout: string, code: string, stderr: string[]): Result =>
      heard ? [0, null, `${stdout}listener got ${code}\n`, []] : [1, null, stdout, stderr];
    const at = dir === 'nested' ? 'nested/sub' : dir;
    const invalid = refused(at);
    return [
      args,
      dir === 'nested'
        ? end(before + ran, 'ERR_INVALID_PACKAGE_CONFIG', invalid)
        : before !== ''
          ? end(before, 'ERR_INVALID_PACKAGE_CONFIG', invalid)
          : [1, null, '', invalid],
      end(before + ran, 'ERR_UNSUPPORTED_DIR_IMPORT', [
        `Error: Directory import '<cwd>/${dir}' is not supported resolving ES modules imported from <cwd>/`,
        "  code: 'ERR_UNSUPPORTED_DIR_IMPORT',",
      ]),
    ];
  });
declared.push(
  [
    token,
    [1, null, '', [`SyntaxError: Unexpected token '}', "{"a":tru}" is not valid JSON`]],
    [0, null, `${ran}listener got ERR_UNSUPPORTED_DIR_IMPORT\n`, []],
  ],
  // The scope's package.json as it was before the preload broke it.
  [breaks, [1, null, ran, refused('breaks/sub')], [0, null, `${ran}app ran\n`, []]],
);
const line = (args: string[], result: Result) =>
  `${JSON.stringify(args)} undefined ${JSON.stringify(result)}\n`;

export default {
  kind: 'child-worker',
  nodeDeclared: (stdout) =>
    declared.reduce(
      (text, [args, node, rifty]) => text.replace(line(args, node), () => line(args, rifty)),
      stdout,
    ),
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
