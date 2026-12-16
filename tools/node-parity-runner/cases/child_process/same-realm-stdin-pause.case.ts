import type { ParityCase } from '../../src/types.ts';

// Leave the writer open. A pending resume must not hold the child after pause.
export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/pause.cjs': `
        const p = process.stdin;
        const op = process.argv[2];
        if (op === 'refill') {
          p.on('data', b => process.nextTick(() => {
            p.pause();
            process.stdout.write(b);
          }));
        } else {
          if (op === 'data') p.on('data', () => {});
          else if (op !== 'read') p.resume();
          p.pause();
          if (op === 'read') p.read();
        }
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      for (const op of ['resume', 'data', 'read', 'refill']) {
        const child = spawn('node', ['pause.cjs', op], { timeout: 1500 });
        let out = '';
        child.stdout.on('data', chunk => out += chunk);
        if (op === 'refill') child.stdin.write('abc');
        child.on('close', (code, signal) => console.log(op, code, signal, out || '-'));
        await new Promise(resolve => child.on('close', resolve));
      }
    })();
  `,
} satisfies ParityCase;
