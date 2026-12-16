import type { ParityCase } from '../../src/types.ts';

// Leave the writer open. A pending resume must not hold the child after pause.
export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/pause.cjs': `
        if (process.argv[2] === 'data') process.stdin.on('data', () => {});
        else process.stdin.resume();
        process.stdin.pause();
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      for (const op of ['resume', 'data']) {
        const child = spawn('node', ['pause.cjs', op], { timeout: 1500 });
        child.on('close', (code, signal) => console.log(op, code, signal));
        await new Promise(resolve => child.on('close', resolve));
      }
    })();
  `,
} satisfies ParityCase;
