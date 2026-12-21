import type { ParityCase } from '../../src/types.ts';

/**
 * Same-realm route (no Worker): `sh -c 'node echo.js'` on a piped stdin — sh's `node` child reads
 * sh's pipe. A same-realm child has no on-demand inherited read (compat ❌), so sh copies its
 * stdin into the child's pipe (declared copy), as before backlog terminal/stdin-read-demand PR 3.
 */
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  setup: {
    files: {
      'project/echo.js': "process.stdin.on('data', (c) => process.stdout.write('got ' + c));\n",
    },
  },
  code: `
const cp = require('node:child_process');
const child = cp.spawn('/bin/sh', ['-c', 'node echo.js'], { env: { PATH: process.env.PATH } });
let out = '';
child.stdout.on('data', (c) => { out += c; });
child.stderr.on('data', (c) => { out += '[err]' + c; });
child.on('close', (code) => console.log(code, JSON.stringify(out)));
child.stdin.end('abc');
`,
} satisfies ParityCase;
