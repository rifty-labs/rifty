import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** When the program after the `--import` modules is compiled, found and started. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 27,
  cwd: '/project',
  setup: {
    files: {
      'project/ok.mjs': "console.log('preload');",
      'project/exit.mjs': 'process.exit(6);',
      'project/timer.mjs': "setTimeout(() => console.log('timer'), 0);",
      // The loop is idle while it waits.
      'project/late.mjs': `await new Promise((resolve) => process.once('beforeExit', resolve));
console.log('late');
`,
      'project/later.mjs': `await new Promise((resolve) => process.once('beforeExit', () => setTimeout(resolve, 5)));
console.log('later');
`,
      'project/server.mjs': `import net from 'node:net';
const server = net.createServer().listen(0);
await new Promise((resolve) => setTimeout(resolve, 50).unref());
server.close();
console.log('served');
`,
      'project/chdir.mjs': "process.chdir('sub');",
      'project/x.cjs': "console.log('outer');",
      'project/sub/x.cjs': "console.log('inner');",
      'project/dir/package.json': '{"module":"modern.mjs"}',
      'project/dir/index.js': "console.log('index');",
      'project/dir/modern.mjs': "console.log('modern');",
      'project/only.mjs': "console.log('only');",
      'project/drop.mjs': `import fs from 'node:fs';
fs.unlinkSync('gone.js');
`,
      'project/hooks.mjs': `import { registerHooks } from 'node:module';
registerHooks({ load: (url, context, next) => next(url, context) });
`,
      'project/finds.mjs': `import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      console.log(error.code, error.message.split('project').length);
      return next(specifier + '.mjs', context);
    }
  },
});
`,
      'project/link.mjs': `import fs from 'node:fs';
fs.symlinkSync('only.mjs', 'made.mjs');
`,
      'project/esm/package.json': '{"module":"modern.mjs"}',
      'project/esm/modern.mjs': "console.log('modern');",
      'project/gone.js': "console.log('gone');",
      'project/gone.js.js': "console.log('not this one');",
      'project/pre.mjs': "console.log('outer pre');",
      'project/sub/pre.mjs': "console.log('inner pre');",
      'project/run.cjs': `process.chdir('sub');
require('node:module').runMain('./x.cjs');
console.log('returned');
`,
    },
  },
  code: `${RUN_NODE}
(async () => {
  const fs = require('node:fs');
  const pre = (name, ...rest) => ['--import', './' + name, ...rest];
  const error = { show: (text) => clean(text).replace(/ \\[\\w+\\]/g, '').match(/^\\w*Error(?=:).*/gm) };
  // Compiled before the preloads, unless the option says CommonJS.
  await run(pre('exit.mjs', '-p', 'await 1'), error);
  await run(pre('exit.mjs', '-e', 'const = 1'), error);
  await run(pre('exit.mjs', '-'), { ...error, input: 'const = 1' });
  await run(pre('exit.mjs', '--input-type=commonjs', '-e', 'const = 1'), error);
  // Started at once, before what the preloads queued.
  await run(pre('timer.mjs', '-e', 'console.log(1)'));
  await run(pre('timer.mjs', '--input-type=module', '-e', 'console.log(1)'));
  // Started however late the preload settles.
  await run(pre('late.mjs', '-e', 'console.log(1)'));
  await run(pre('late.mjs', '-p', '123'));
  await run(pre('late.mjs', '--input-type=module', '-e', 'console.log(1); await 1; console.log(2)'));
  await run(pre('late.mjs', '-e', 'throw new TypeError()'), error);
  await run(pre('later.mjs', '-'), { input: 'console.log(1)' });
  await run(pre('later.mjs', '--check', '-'), { ...error, input: 'const = 1' });
  await run(pre('later.mjs', 'x.cjs'));
  await run(pre('server.mjs', '-e', 'console.log(1)'));
  // Found as \`require\` finds it, then imported by that path alone.
  await run(pre('ok.mjs', 'dir'));
  for (const name of ['ok.mjs', 'hooks.mjs']) {
    await run(pre(name, 'only'), error);
    await run(pre(name, 'esm'), error);
  }
  await run(pre('finds.mjs', 'only'));
  await run(pre('chdir.mjs', 'none'), error);
  await run(pre('link.mjs', 'made.mjs'));
  await run(pre('drop.mjs', 'gone'), error);
  fs.writeFileSync('gone.js', '1');
  await run(pre('drop.mjs', '--check', 'gone.js'), error);
  // The cwd the preloads left: an ES module text's base, not a script's.
  await run(pre('chdir.mjs', '-e', "await import('./x.cjs')"));
  await run(pre('chdir.mjs', '-e', "require('./x.cjs'); import('./x.cjs')"));
  await run(pre('pre.mjs', 'run.cjs'));
})();
`,
} satisfies ParityCase;
