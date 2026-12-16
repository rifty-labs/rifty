import type { ParityCase } from '../../src/types.ts';

export default {
  patchesSharedRealm: true,
  stdin: [new TextEncoder().encode('abc')],
  cwd: '/project',
  setup: {
    files: {
      'project/idle.cjs': `
        const p = process.stdin;
        if (p.fd !== 0 || p.isTTY) process.exit(2);
        p.pause();
        p.unref();
        p.destroy();
      `,
    },
  },
  code: `
    const child = require('node:child_process').spawn('node', ['idle.cjs'], { stdio: 'inherit' });
    child.on('close', code => {
      console.log('child', code);
      let text = '';
      process.stdin.on('data', b => text += b);
      process.stdin.on('end', () => console.log('parent', text));
    });
  `,
} satisfies ParityCase;
