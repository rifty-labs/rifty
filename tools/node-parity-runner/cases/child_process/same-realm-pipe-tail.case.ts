import type { ParityCase } from '../../src/types.ts';

export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/leaf.cjs': 'process.stdin.resume();',
      'project/middle.cjs': `
        const cp = require('node:child_process');
        const leaf = cp.spawn('node', ['leaf.cjs']);
        process.on('uncaughtException', err => console.log(err.message));
        const pipe = leaf.stdout;
        pipe.pause();
        pipe.unshift('two');
        pipe.unshift('one');
        pipe.on('data', b => {
          console.log(String(b));
          if (String(b) === 'one') throw Error('caught');
        });
        pipe.resume();
        setImmediate(() => {
          console.log('left', pipe.readableLength);
          leaf.stdin.end();
        });
      `,
    },
  },
  code: `
    const child = require('node:child_process').spawn('node', ['middle.cjs']);
    let out = '', err = '';
    child.stdout.on('data', b => out += b);
    child.stderr.on('data', b => err += b);
    child.on('close', code => console.log(JSON.stringify([code, out.trim(), err])));
  `,
} satisfies ParityCase;
