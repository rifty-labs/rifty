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
    },
  },
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  code: "require('node:child_process').spawn(process.execPath, ['-r', './register.cjs', 'main.tsx'], { stdio: 'inherit' }).on('close', (code) => console.log('exit', code));",
} satisfies ParityCase;
