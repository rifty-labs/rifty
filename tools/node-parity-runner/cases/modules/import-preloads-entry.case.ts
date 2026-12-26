import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** What Node fixes before the `--import` modules run, and what runs inside their promise. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 26,
  cwd: '/project',
  setup: {
    links: { 'project/link': 'main.cjs' },
    files: {
      'project/ok.mjs': "console.log('preload', typeof fs);",
      'project/exit.mjs': 'process.exit(6);',
      'project/stalled.mjs': `process.on('beforeExit', () => console.log('beforeExit'));
process.on('exit', (code) => console.log('exit', code));
setTimeout(() => console.log('timer'), 5);
await new Promise(() => {});
`,
      'project/caught.mjs':
        "process.on('uncaughtException', (error, origin) => console.log('caught', error.code ?? error.name, origin));",
      'project/spoil.mjs': `import fs from 'node:fs';
fs.writeFileSync('victim.cjs', 'const = 1');
fs.writeFileSync('gen.cjs', "console.log('written by the preload')");
`,
      'project/swap.mjs': `import fs from 'node:fs';
fs.unlinkSync('link');
fs.symlinkSync('other.cjs', 'link');
`,
      'project/chdir.cjs': "process.chdir(__dirname + '/sub');",
      'project/pre.mjs': "console.log('outer pre');",
      'project/sub/pre.mjs': "console.log('inner pre');",
      'project/suffix.cjs':
        "for (const suffix of ['.ts', '.cts']) require.extensions[suffix] = () => console.log('hook');",
      'project/typed.cts': "const text: string = 'typed'; console.log(text);",
      'project/typed.ts': "const text: string = 'typed'; console.log(text);",
      'project/main.cjs': "console.log('main');",
      'project/other.cjs': "console.log('other');",
      'project/victim.cjs': "console.log('victim');",
      'project/gen.cjs': "console.log('before');",
      'project/bad.cjs': 'const = 1;',
      'project/record.cjs':
        'console.log(module.id, module.parent, require.main === module, process.mainModule === module);',
      'project/load.cjs': "require('node:module')._load('./record.cjs', null, true);",
      'project/run.cjs': `const { runMain } = require('node:module');
runMain(process.env.MAIN);
console.log('returned');
`,
    },
  },
  code: `${RUN_NODE}
(async () => {
  const pre = (name, ...rest) => ['--import', './' + name, ...rest];
  const error = { show: (text) => clean(text).match(/^\\w*Error(?=[: ])/gm) };
  // Never settles: the loop runs out, the program does not start.
  await run(pre('stalled.mjs', '-e', 'console.log(1)'));
  await run(pre('stalled.mjs', '-p', '1'));
  await run(pre('stalled.mjs', '-'), { input: 'console.log(1)' });
  await run(pre('stalled.mjs', '--check', '-'), { input: '1' });
  await run(pre('stalled.mjs', 'main.cjs'));
  // Read or refused before the preloads.
  await run(pre('exit.mjs', '--check', 'none.cjs'), error);
  await run(pre('spoil.mjs', '--check', 'victim.cjs'));
  await run(pre('exit.mjs', '--input-type=module', '-p', '1'), error);
  await run(pre('swap.mjs', 'link'));
  // Read after them.
  await run(pre('exit.mjs', '--check', '-'), { input: 'const = 1' });
  await run(pre('spoil.mjs', 'gen.cjs'));
  // Whose failure it is.
  await run(pre('caught.mjs', '-e', 'throw new TypeError()'));
  await run(pre('caught.mjs', '-'), { input: 'throw new TypeError()' });
  await run(pre('caught.mjs', '--input-type=module', '-e', 'throw new TypeError()'));
  // Without a preload too: 'beforeExit' once.
  await run(['--input-type=module', '-e', "process.on('beforeExit', () => console.log('beforeExit')); await new Promise(() => {})"], { show: () => '' });
  await run(pre('caught.mjs', '--check', 'bad.cjs'));
  await run(pre('caught.mjs', '--check', '-'), { input: 'const = 1' });
  // What the preloads see, and from where.
  await run(pre('ok.mjs', '-p', '1'));
  await run(pre('ok.mjs', '-'), { input: '1' });
  await run(['--import', './pre.mjs', '-r', './chdir.cjs', 'main.cjs']);
  // The main is a module as any other; one loaded by hand is not.
  await run(pre('suffix.cjs', 'typed.cts'));
  await run(pre('suffix.cjs', 'typed.ts'));
  await run(pre('ok.mjs', 'load.cjs'));
  for (const MAIN of ['./main.cjs', './record.cjs']) await run(pre('ok.mjs', 'run.cjs'), { env: { MAIN } });
  await run(pre('caught.mjs', 'run.cjs'), { env: { MAIN: './none.cjs' } });
})();
`,
} satisfies ParityCase;
