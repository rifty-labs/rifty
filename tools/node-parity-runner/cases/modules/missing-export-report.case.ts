import type { ParityCase } from '../../src/types.ts';

/** `node <file>` that does not link: the whole report, its place printed once. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 5,
  setup: {
    files: {
      'own.mjs': 'export const a = 1;\n',
      'file.cjs': 'exports.a = 1;\n',
      'bad.mjs': "console.log('never');\nimport { zz } from './own.mjs';\n",
      'named.mjs': "import { a, zz as q } from './file.cjs';\n",
      'caught.mjs':
        "import('./bad.mjs').catch((e) => { console.log(e.message); setTimeout(() => { throw e; }); });\n",
      'required.cjs': "Error.stackTraceLimit = 30;\nrequire('./named.mjs');\n",
      'printed.cjs':
        "try { require('./bad.mjs'); } catch (e) { console.log(String(e.stack).split('\\n')[0]); }\n",
    },
  },
  code: `
const { spawn } = require('node:child_process');
const files = ['bad.mjs', 'named.mjs', 'caught.mjs', 'required.cjs', 'printed.cjs'];
(function next() {
  const file = files.shift();
  if (!file) return;
  const child = spawn('node', [file]);
  const told = { stdout: '', stderr: '' };
  for (const of of ['stdout', 'stderr']) child[of].on('data', (data) => { told[of] += data; });
  child.on('close', (code) => {
    // Node's own frames are its own; none of the program's or of another name is left out.
    const err = told.stderr.split('\\n').filter((line) => !/^    at .*\\(?node:internal/.test(line));
    console.log(file, code, told.stdout, err.join('\\n').replace(/(?:file:\\/\\/)?\\/(?:[^\\s()]*\\/)?(?=\\w+\\.[cm]js)/g, '<here>/'));
    next();
  });
})();
`,
} satisfies ParityCase;
