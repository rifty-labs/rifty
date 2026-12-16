import type { ParityCase } from '../../src/types.ts';

// Neither hidden descriptor has a child.stdin on which the parent could signal EOF.
export default {
  patchesSharedRealm: true,
  stdin: [new TextEncoder().encode('abc')],
  cwd: '/project',
  setup: {
    files: {
      'project/read.cjs': `
        process.stdin.pause();
        (async () => {
          let body = '';
          for await (const bytes of process.stdin) body += bytes;
          console.log('end=' + body);
        })();
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      for (const mode of ['ignore', 'inherit']) {
        const child = spawn('node', ['read.cjs'], { stdio: [mode, 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', bytes => out += bytes);
        child.stderr.on('data', bytes => err += bytes);
        const code = await new Promise(resolve => child.on('close', resolve));
        console.log(mode, JSON.stringify([out, err, code]));
      }
    })();
  `,
} satisfies ParityCase;
