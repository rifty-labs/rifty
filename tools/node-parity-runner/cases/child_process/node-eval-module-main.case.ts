import type { ParityCase } from '../../src/types.ts';

/**
 * `import.meta.main` of a `-e`/`--eval`/stdin ES module: true where its type is stated
 * (`--input-type=module[-typescript]`) or detected without the stripper (`--no-strip-types`),
 * false where detected beside it (Node v24.16.0 `evalTypeScriptModuleEntryPoint`).
 */
export default {
  cwd: '/project',
  setup: { files: { 'project/package.json': '{}' } },
  code: `
const cp = require('node:child_process');
const run = (label, args, input = '') => new Promise((resolve) => {
  const child = cp.spawn('node', args);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', (code) => {
    console.log(label, JSON.stringify(out), code);
    resolve();
  });
  child.stdin.on('error', () => {}).end(input);
});
const P = 'console.log(import.meta.main); if (import.meta.main) console.log("started");';
const T = 'const n: number = 1; ';
(async () => {
  for (const [label, flags, text] of [
    ['detected', [], "import 'node:fs'; " + P],
    ['detected await', [], 'await 1; ' + P],
    ['detected typed', [], T + "import 'node:fs'; " + P],
    ['module', ['--input-type=module'], P],
    ['module-typescript', ['--input-type=module-typescript'], T + P],
    ['no-strip-types detected', ['--no-strip-types'], "import 'node:fs'; " + P],
    ['no-strip-types await', ['--no-strip-types'], 'await 1; ' + P],
    ['no-strip-types module', ['--no-strip-types', '--input-type=module'], P],
  ]) {
    await run('-e ' + label, [...flags, '-e', text]);
    await run('--eval ' + label, [...flags, '--eval', text]);
    await run('stdin ' + label, flags, text);
  }
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 24,
} satisfies ParityCase;
