import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

const SHAPE = `console.log(module.id.split('/').pop(), module.parent, require.main === module,
  process.mainModule === module, Object.keys(require.cache).length, globalThis.A);`;

/**
 * `--import`: its modules load one after another before the program, an eval, stdin or `--check`,
 * after the `--require` ones; the program's file then goes through the ES module loader.
 */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 30,
  cwd: '/project',
  setup: {
    files: {
      'project/a.mjs': `import { isMainThread } from 'node:worker_threads';
console.log('a', JSON.stringify(process.execArgv), process.argv.length, typeof process.mainModule, import.meta.main, isMainThread);
await new Promise((resolve) => setTimeout(resolve, 5));
globalThis.A = (globalThis.A ?? 0) + 1;
`,
      'project/b.mjs': `console.log('b', globalThis.A);
process.on('exit', (code) => console.log('b exit', code));
`,
      'project/c.cjs': "console.log('c', module.id === __filename, globalThis.A);",
      'project/bad.mjs': "throw new Error('preload fails');",
      'project/bad.cjs': "throw new Error('cjs preload fails');",
      'project/caught.mjs':
        "process.on('uncaughtException', (error, origin) => console.log('caught', error.code, error.message.split(' imported')[0].split('/').pop(), origin));",
      'project/exit.mjs': 'process.exit(5);',
      'project/stalled.mjs':
        "process.on('exit', (c) => console.log('stalled', c)); await new Promise(() => {});",
      'project/hooks.mjs': `import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, next) {
    console.log('resolve', specifier.split('/').pop(), context.parentURL?.split('/').pop());
    return next(specifier, context);
  },
  load(url, context, next) {
    const loaded = next(url, context);
    return { ...loaded, source: loaded.source && String(loaded.source).replace('HOOK', 'hooked') };
  },
});
`,
      'project/node_modules/pre/package.json':
        '{"exports":{"import":"./i.mjs","require":"./r.cjs"}}',
      'project/node_modules/pre/i.mjs': "console.log('pre by import');",
      'project/node_modules/pre/r.cjs': "console.log('pre by require');",
      'project/shape.cjs': SHAPE,
      'project/shape.js': SHAPE,
      'project/noext': SHAPE,
      'project/dir/index.js': SHAPE,
      'project/x.foo': SHAPE,
      'project/shape.cts': `const text: string = 'cts'; console.log(text, module.parent, require.main === module);`,
      'project/main.mjs': `console.log('main', globalThis.A, import.meta.main, typeof process.mainModule, 'HOOK');`,
      'project/syntax.cjs': 'const = 1;',
      'project/throws.cjs': "throw new Error('main fails');",
    },
  },
  code: `${RUN_NODE}
(async () => {
  const A = ['--import', './a.mjs'];
  // The \`[CODE]\` of the header is the browser row's: this runner's V8 prints rifty's error (ADR-0581).
  const error = { show: (err) => clean(err).replace(/^(\\w+) \\[ERR_\\w+\\]:/gm, '$1:').match(/^\\S*Error.*$/gm) };
  await run([...A, 'shape.cjs']);
  await run(['--import', './b.mjs', '-r', './c.cjs', '--import=./a.mjs', 'main.mjs']);
  await run(['shape.cjs'], { env: { NODE_OPTIONS: '--import ./a.mjs --import ./a.mjs' } });
  await run(['--import', './c.cjs', '--import', 'node:fs', '--import', 'pre', 'shape.cjs']);
  await run(['--import', './hooks.mjs', 'main.mjs']);
  await run(['--import', './hooks.mjs', 'shape.cjs']);
  // The program: what Node gives the ES module loader keeps its own name for it.
  for (const main of ['shape.js', './shape', 'dir', 'noext', 'shape.cts', 'throws.cjs']) await run(['--import', './b.mjs', main], error);
  for (const main of ['throws.cjs', 'x.foo', 'none.js']) await run(['--import', './caught.mjs', main]);
  // No program file.
  await run([...A, '-e', 'console.log("eval", A)']);
  await run([...A, '-p', 'A']);
  await run([...A, '--input-type=module', '-e', 'console.log("eval", A)']);
  await run([...A, '-'], { input: 'console.log("stdin", A)' });
  await run([...A, '--check', 'shape.cjs']);
  await run([...A, '--check', 'syntax.cjs'], { show: (text) => /SyntaxError/.test(text) });
  // A preload that fails, exits, or never settles.
  for (const pre of ['./bad.mjs', './bad.cjs', './none.mjs', './exit.mjs', './stalled.mjs'])
    await run(['--import', './b.mjs', '--import', pre, 'shape.cjs'], error);
  for (const pre of ['./bad.mjs', './none.mjs', 'nopkg', ''])
    await run(['--import', './caught.mjs', '--import', pre, 'shape.cjs']);
})();
`,
} satisfies ParityCase;
