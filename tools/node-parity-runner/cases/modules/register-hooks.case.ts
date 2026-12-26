import { readFileSync, readdirSync } from 'node:fs';
import type { ParityCase } from '../../src/types.ts';

const root = new URL('../../../../tests/fixtures/register-hooks/', import.meta.url);
const files: Record<string, string> = {};
for (const [from, to] of [
  ['', 'project/'],
  ['dual/', 'project/node_modules/dual/'],
] as const) {
  for (const entry of readdirSync(new URL(`./${from}`, root), { withFileTypes: true })) {
    if (entry.isFile())
      files[`${to}${entry.name}`] = readFileSync(new URL(`${from}${entry.name}`, root), 'utf8');
  }
}

/**
 * `module.registerHooks()`: the order hooks are asked in and with what, a chain of them, what a
 * hook may answer for a file of each format, modules that are no file, and the process's main.
 */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 15,
  cwd: '/project',
  setup: { files },
  code: `
const { spawn } = require('node:child_process');
const root = require('node:url').pathToFileURL(process.cwd()).href;
const run = (args) => new Promise((resolve) => {
  const child = spawn(process.execPath, args);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve([code, out]));
});
(async () => {
  const programs = [['order.cjs'], ['chain.cjs'], ['fresh.cjs'], ['virtual.cjs'], ['meta.mjs'], ['instances.mjs'], ['types.mjs'], ['patched.cjs'], ['caller.cjs'],
    ['-r', './pre.cjs', 'main.cjs'], ['-r', './pre.cjs', 'main.mjs'], ['-r', './pre.cjs', 'es.js'],
    ['-r', './typed.cjs', 'typed-main.ts'], ['-r', './typed.cjs', 'typed-module.ts'],
    ['-r', './main-url.cjs', 'main-url.mjs']];
  for (const args of programs) {
    const [code, out] = await run(args);
    console.log('==', args.join(' '), code);
    process.stdout.write(out.replaceAll(root, ''));
  }
})();
`,
};

export default c;
