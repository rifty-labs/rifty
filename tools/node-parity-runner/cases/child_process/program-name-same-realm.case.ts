import type { ParityCase } from '../../src/types.ts';

/** The names of a child on rifty's same-realm route, by each way to start it. */
const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/names.cjs': `
const { basename } = require('node:path');
console.log([process.argv0, process.title, process.execPath, process.argv[0]].map((name) => basename(name)).join(' '));
`,
    },
  },
  code: `
    const cp = require('node:child_process');
    (async () => {
      for (const start of [
        () => cp.spawn(process.execPath, ['names.cjs']),
        () => cp.execFile(process.execPath, ['names.cjs']),
        () => cp.fork('names.cjs', [], { silent: true }),
      ])
        await new Promise((resolve) => {
          const child = start();
          child.stdout.on('data', (text) => process.stdout.write(String(text)));
          child.on('close', resolve);
        });
    })();
  `,
};

export default c;
