import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** A replaced `.js` handler that does not read its file: neither does the loader, and nothing of the file is told. */
const program = (
  main: boolean,
) => `const Module = require('node:module'), path = require('node:path');
const { _load } = Module, js = Module._extensions['.js'];
Module._load = function (...args) { return _load.apply(this, args); };
Module._extensions['.js'] = (module, file) => {
  if (/given\\.js/.test(file)) module.exports = 'given ' + path.basename(file);
  else js(module, file);
};
const told = (f) => { try { return f(); } catch (e) { return e.code; } };
${
  main
    ? "process.on('exit', () => console.log('main', process.mainModule?.exports));"
    : `for (const file of ['./broken/given.js', './locked-given.js', './esm-given.js', './broken/read.js', './broken/given.js', './fine.js'])
  console.log(file, told(() => require(file)), require.main === module);`
}
`;
const files = {
  'project/package.json': '{}',
  'project/broken/package.json': '{ "type": ',
  'project/broken/given.js': 'module.exports = "read";',
  'project/broken/read.js': 'module.exports = "read";',
  'project/locked-given.js': 'module.exports = "read";',
  'project/esm-given.js': 'export default 1;',
  'project/broken/given.cjs': 'module.exports = "read";',
  'project/fine.js': 'module.exports = "fine";',
  'project/run.cjs': program(false),
  'project/preload.cjs': program(true),
};

const runs = [
  ['run.cjs'],
  ...[
    'broken/given.js',
    'broken/given.cjs',
    'broken/nope.js',
    'locked-given.js',
    'esm-given.js',
    'fine.js',
  ].map((file) => ['-r', './preload.cjs', file]),
];

export default {
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: runs.length,
  setup: { files },
  code: `${RUN_NODE}
require('node:fs').chmodSync('locked-given.js', 0);
const kind = (text) => /[A-Za-z]*Error|$/.exec(text)[0];
(async () => { for (const args of ${JSON.stringify(runs)}) await run(args, { show: kind }); })();`,
} satisfies ParityCase;
