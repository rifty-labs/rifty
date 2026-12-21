import type { ParityCase } from '../../src/types.ts';

// An end listener alone neither starts reading nor keeps a child alive.
export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/idle.cjs': `
        process.stdin.on('end', () => console.log('unexpected EOF'));
        console.log('listening');
      `,
    },
  },
  code: `
    const child = require('node:child_process').spawn('node', ['idle.cjs']);
    child.stdout.pipe(process.stdout);
    child.on('close', (code, signal) => console.log('closed', code, signal));
    child.stdin.end();
  `,
} satisfies ParityCase;
