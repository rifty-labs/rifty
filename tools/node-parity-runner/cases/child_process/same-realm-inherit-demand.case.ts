import type { ParityCase } from '../../src/types.ts';

// The fallback cannot share an open file description. No reader may take
// the parent's bytes until that sharing exists, even through a nested spawn.
const ops = ['resume', 'data', 'readable', 'read', 'pipe', 'sync', 'async'];
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/leaf.cjs': `
        const op = process.argv[2], p = process.stdin, fs = require('fs');
        if (op === 'data' || op === 'readable') p.on(op, () => {});
        if (op === 'resume') p.resume();
        if (op === 'read') p.read();
        if (op === 'pipe') p.pipe(process.stdout);
        if (op === 'sync') fs.readSync(0, Buffer.alloc(1), 0, 1, null);
        if (op === 'async') fs.read(0, Buffer.alloc(1), 0, 1, null, e => { if (e) process.stderr.write(e.name); });
      `,
      'project/middle.cjs': `
        const { spawn } = require('node:child_process');
        (async () => {
          for (const op of ${JSON.stringify(ops)}) {
            const c = spawn('node', ['leaf.cjs', op], { stdio: ['inherit', 'pipe', 'pipe'] });
            let err = '';
            c.stderr.on('data', b => err += b);
            const code = await new Promise(resolve => c.once('close', resolve));
            console.log(op, code, err.includes('NotImplementedError'));
          }
          let text = '';
          process.stdin.on('data', b => text += b);
          process.stdin.on('end', () => console.log('later=' + text));
        })();
      `,
    },
  },
  code: `
    const c = require('child_process').spawn('node', ['middle.cjs']);
    c.stdout.pipe(process.stdout);
    c.stdin.end('abc');
    c.on('close', code => console.log('middle', code));
  `,
  nodeDeclared(oracle) {
    const rows = ops.map((op) => `${op} 0 false`);
    if (oracle.trim() !== [...rows, 'later=', 'middle 0'].join('\n')) throw new Error(oracle);
    const refused = ops.map((op) => `${op} ${op === 'async' ? 0 : 1} true`);
    return [...refused, 'later=abc', 'middle 0'].join('\n');
  },
} satisfies ParityCase;
