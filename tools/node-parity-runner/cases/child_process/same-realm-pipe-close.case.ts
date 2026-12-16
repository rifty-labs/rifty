import type { ParityCase } from '../../src/types.ts';

export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/leaf.cjs': 'process.stdout.write("leaf");',
      'project/middle.cjs': `
        const cp = require('node:child_process');
        const fs = require('node:fs');
        const leaf = cp.spawn('node', ['leaf.cjs']);
        for (const name of ['stdout', 'stderr']) {
          leaf[name].resume();
          leaf[name].once('close', () => fs.writeSync(1, name + ' '));
        }
      `,
    },
  },
  code: `
    const child = require('node:child_process').spawn('node', ['middle.cjs']);
    let out = '', err = '';
    child.stdout.on('data', b => out += b);
    child.stderr.on('data', b => err += b);
    child.on('close', code => console.log(JSON.stringify([code, out.trim().split(' ').sort(), err])));
  `,
} satisfies ParityCase;
