import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * A directory main whose package.json is broken: Node's `resolveMainPath` refuses it after the
 * `--require` modules, before the `--import` ones. What the path alone does not read (the found
 * file's own scope, `nested`), or a miss, its import reports after them.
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
];

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  cwd: '/project',
  setup: {
    files: {
      'project/listen.mjs': listen,
      'project/listen.cjs': listen,
      'project/exit.mjs': exit,
      'project/exit.cjs': exit,
      'project/plain.mjs': "console.log('preload ran');",
      'project/bad/package.json': '{',
      'project/bad/index.js': "console.log('index ran');",
      'project/nested/package.json': '{"main":"./sub/app.js"}',
      'project/nested/sub/package.json': '{',
      'project/nested/sub/app.js': "console.log('app ran');",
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
