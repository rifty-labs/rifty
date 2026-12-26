import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from './node-command-line-program.ts';

/** TypeScript behind a preload: `--no-strip-types` under `registerHooks()`, when `-e` text is stripped
 * beside `--import`, what an `uncaughtException` listener reads. */
export default {
  setup: {
    files: {
      'project/hooks.cjs': `require('node:module').registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (/\\.[cm]?ts$/.test(url)) console.log('load', url.split('/').pop(), loaded.format);
  return loaded;
} });`,
      'project/plain.ts': 'const a: number = 1; console.log("plain", a);',
      'project/js/a.mts': 'console.log("a.mts");',
      'project/js/a.cts': 'console.log("a.cts");',
      'project/js/a.ts': 'console.log("a.ts");',
      'project/esm/package.json': '{"type":"module"}',
      'project/esm/a.ts': 'console.log("esm a.ts");',
      'project/told.mjs': `console.log('preload');
let told = 'none';
process.on('warning', (w) => { told = w.name; }).on('exit', () => console.log(told));`,
      'project/caught.cjs': `process.on('uncaughtException', (e) => {
  console.log(JSON.stringify(e.stack.split('\\n    at ')[0].replace(/ \\[ERR_\\w+\\]/, '')), e.code);
});`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
(async () => {
  const show = (err) => clean(err).match(/Unknown file.*$|Missing initializer.*|Transform Types.*$/mg);
  const each = \`(async () => {
    for (const f of ["./plain.ts", "./js/a.mts", "./js/a.cts", "./js/a.ts"]) {
      try { require(f); } catch (e) { console.log(f, e.message.match(/Missing init.*/)?.[0]); }
    }
    for (const f of ["./plain.ts", "./js/a.mts", "./js/a.cts", "./js/a.ts", "./esm/a.ts"])
      await import(f).catch((e) => console.log(f, e.code));
  })()\`;
  const hooked = ['--no-strip-types', '-r', './hooks.cjs'];
  await run([...hooked, '-e', each], { show });
  await run(['-r', './hooks.cjs', '-e', each], { show });
  for (const file of ['plain.ts', 'js/a.mts', 'js/a.cts', 'js/a.ts', 'esm/a.ts'])
    await run([...hooked, file], { show });
  // Told: the text was stripped once the preloads had run.
  const told = ['--experimental-transform-types', '--import', './told.mjs'];
  await run([...told, '-e', 'export const x: number = 1; console.log(x)'], { show });
  await run([...told, '-e', 'const x: number = 1; console.log(x); export { x }'], { show });
  await run([...told, '-e', 'const x: number = 1; console.log(x)'], { show });
  await run([...told, '--input-type=module-typescript', '-e', 'export const x: number = 1; console.log(x)'], { show });
  for (const flags of [['--experimental-transform-types', '--no-strip-types'], ['--no-strip-types', '--experimental-transform-types']])
    await run([...flags, '-p', 'process.features.typescript + " " + process.sourceMapsEnabled'], { show });
  const caught = ['-r', './caught.cjs'];
  for (const source of ['let a = ;', 'const value /* hello */: number', 'const value /* hello */;', 'new.target',
    'let s = 1; await 1; enum', 'let a = 1;\\r\\n\\tlet b = ;\\r\\n', 'await (1', 'foo(1 2)', 'let a = ', 'let a = 1; let a: number = 2'])
    await run([...caught, '-e', source], { show });
  await run([...caught, '--input-type=commonjs', '-e', 'let a = ;'], { show });
  await run([...caught, '--no-strip-types', '-e', 'let a: number = 1'], { show });
  await run([...caught, '--input-type=commonjs-typescript', '-e', 'let a: = 1'], { show });
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 26,
} satisfies ParityCase;
