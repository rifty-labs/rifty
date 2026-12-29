import type { ParityCase } from '../../src/types.ts';

const MONITOR = `
let told = 0;
process.on('uncaughtExceptionMonitor', (error, origin) => console.log('monitor', ++told, error.message, origin));
process.on('exit', (code) => console.log('exit', code, told));
`;
const LISTENER = `${MONITOR}
process.on('uncaughtException', (error) => { throw new Error('listener of ' + error.message); });
`;
const EXITS = `${MONITOR}
process.on('uncaughtException', () => process.exit(4));
`;

/** An error of the program's main that ends it is told once: to the monitor, and by the report. */
export default {
  setup: {
    files: {
      'project/setup.mjs': 'globalThis.ready = 1;',
      'project/load.cjs':
        "const M = require('module'); const load = M._load; M._load = function () { return load.apply(this, arguments); };",
      ...Object.fromEntries(
        Object.entries({ monitor: MONITOR, listener: LISTENER, exits: EXITS }).flatMap(
          ([name, text]) => [
            [`project/${name}.cjs`, `${text}throw new Error('cjs');`],
            [`project/${name}.mjs`, `${text}throw new Error('esm');`],
          ],
        ),
      ),
    },
  },
  cwd: '/project',
  code: `
const { spawn } = require('node:child_process');
const one = (args) => new Promise((resolve) => {
  const child = spawn('node', args);
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code) => resolve('$ ' + args.join(' ') + '\\n' + out
    + (err.match(/^Error: .*/gm) ?? []).join('\\n') + ' ' + code));
});
const runs = [];
for (const flags of [[], ['--import', './setup.mjs'], ['-r', './load.cjs']])
  for (const name of ['monitor', 'listener', 'exits'])
    for (const file of [name + '.cjs', name + '.mjs']) runs.push([...flags, file]);
(async () => { for (const text of await Promise.all(runs.map(one))) console.log(text); })();`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 18,
} satisfies ParityCase;
