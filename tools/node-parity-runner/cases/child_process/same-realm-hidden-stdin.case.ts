import type { ParityCase } from '../../src/types.ts';

// Neither hidden descriptor has a child.stdin on which the parent could signal EOF.
export default {
  patchesSharedRealm: true,
  stdin: [new TextEncoder().encode('abc')],
  cwd: '/project',
  setup: {
    files: {
      'project/read.cjs': `
        if (process.argv[2] === 'ignore') console.log(typeof process.stdin.unref);
        process.stdin.pause();
        (async () => {
          let body = '';
          for await (const bytes of process.stdin) body += bytes;
          console.log('end=' + body);
        })().catch(error => console.log(error.name, error.feature));
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    (async () => {
      for (const mode of ['ignore', 'inherit']) {
        const child = spawn('node', ['read.cjs', mode], { stdio: [mode, 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', bytes => out += bytes);
        child.stderr.on('data', bytes => err += bytes);
        const code = await new Promise(resolve => child.on('close', resolve));
        console.log(mode, JSON.stringify([out, err, code]));
      }
    })();
  `,
  nodeDeclared(oracle) {
    const inherited = 'inherit ["end=abc\\n","",0]';
    if (!oracle.includes(inherited)) throw new Error(oracle);
    return oracle.replace(
      inherited,
      'inherit ["NotImplementedError child_process.same-realm.stdin.inherit\\n","",0]',
    );
  },
} satisfies ParityCase;
