import type { ParityCase } from '../../src/types.ts';

/** `node -r ts-node/register script.ts`: the hook compiles a main whose own text is no CommonJS. */
export default {
  setup: {
    files: {
      'project/register.cjs': `
const fs = require('fs');
require.extensions['.tsx'] = (m, f) => m._compile(
  fs.readFileSync(f, 'utf8').replace(/import (.*) from (.*);/, 'const $1 = require($2);').replace(': number', ''), f);
`,
      'project/main.tsx':
        "import { v } from './dep';\nconst n: number = v;\nconsole.log('main', n, require.main === module);\nexports.n = n;",
      'project/dep.tsx': 'exports.v = 42;',
      // ts-node with "module": "ESNext": the hook leaves the ES module syntax.
      'project/esm.cjs':
        "require.extensions['.ts'] = (m, f) => m._compile(require('fs').readFileSync(f, 'utf8').replace(': number', ''), f);",
      'project/esm.ts':
        "import path from 'node:path';\nconst n: number = await 1;\nconsole.log('esm main', n, path.sep, typeof require, process.mainModule === undefined, import.meta.main);",
      'project/js.cjs': "require.extensions['.js'] = (m) => console.log('hook', m.id);",
      'project/commonjs/package.json': '{"type":"commonjs"}',
      'project/commonjs/cli': "import p from 'node:path';\nconsole.log(p.sep);",
      'project/commonjs/cli.js': "import p from 'node:path';\nconsole.log(p.sep);",
    },
  },
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 4,
  code: `
const { spawn } = require('node:child_process');
const runs = [['./register.cjs', 'main.tsx'], ['./esm.cjs', 'esm.ts'], ['./js.cjs', 'commonjs/cli'], ['./js.cjs', 'commonjs/cli.js']];
const next = () => {
  const run = runs.shift();
  if (run) spawn(process.execPath, ['-r', ...run], { stdio: 'inherit' })
    .on('close', (code) => { console.log(run[1], 'exit', code); next(); });
};
next();
`,
} satisfies ParityCase;
