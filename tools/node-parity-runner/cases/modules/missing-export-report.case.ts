import type { ParityCase } from '../../src/types.ts';

/** `node <file>` that does not link: the whole report, its place printed once. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 3,
  setup: {
    files: {
      'own.mjs': 'export const a = 1;\n',
      'file.cjs': 'exports.a = 1;\n',
      'bad.mjs': "console.log('never');\nimport { zz } from './own.mjs';\n",
      'named.mjs': "import { a, zz as q } from './file.cjs';\n",
      'caught.mjs':
        "import('./bad.mjs').catch((e) => { console.log(e.message); setTimeout(() => { throw e; }); });\n",
    },
  },
  code: `
const { spawn } = require('node:child_process');
const files = ['bad.mjs', 'named.mjs', 'caught.mjs'];
(function next() {
  const file = files.shift();
  if (!file) return;
  const child = spawn('node', [file]);
  const told = { stdout: '', stderr: '' };
  for (const of of ['stdout', 'stderr']) child[of].on('data', (data) => { told[of] += data; });
  child.on('close', (code) => {
    const err = told.stderr.split('\\n').filter((line) => !line.startsWith('    at '));
    console.log(file, code, told.stdout, err.join('\\n').replace(/file:\\/\\/\\S*\\//g, '<here>/'));
    next();
  });
})();
`,
} satisfies ParityCase;
