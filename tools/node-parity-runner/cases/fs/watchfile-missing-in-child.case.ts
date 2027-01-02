import type { ParityCase } from '../../src/types.ts';

/**
 * A child's `fs.watchFile` of a missing file, its listener throws at the zeroed call: the child's
 * fatal error, its parent goes on. A child in its parent's realm (this runner's): the call on the
 * realm's timer threw into the parent.
 * The poll is still the realm's (backlog `runtime-js/same-realm-child-watchfile`): none is needed here.
 */
const c: ParityCase = {
  cwd: '/app',
  drainCapMs: 10_000,
  patchesSharedRealm: true,
  setup: {
    files: {
      'app/child.js': `
        const fs = require('node:fs');
        const own = process;
        fs.watchFile('none', (curr, prev) => {
          fs.unwatchFile('none');
          console.log('told', curr.size, prev.size, process === own);
          throw new Error('of the child');
        });
        console.log('ready');
      `,
    },
  },
  code: `
    require('node:child_process').exec('node child.js', (error, stdout, stderr) => {
      console.log(error.code, JSON.stringify(stdout), stderr.includes('of the child'));
    });
  `,
};

export default c;
