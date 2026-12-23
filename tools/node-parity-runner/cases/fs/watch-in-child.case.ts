import type { ParityCase } from '../../src/types.ts';

/** A child whose only work is a watch: it stays alive, and its watchers report in one turn. */
export default {
  cwd: '/project',
  stdin: [],
  drainCapMs: 10_000,
  setup: {
    files: {
      'project/child.js': `
        const fs = require('fs');
        const own = process;
        let turn = 0;
        const seen = [];
        const on = (who) => () => {
          seen.push(who + ' ' + turn + ' ' + (process === own));
          setImmediate(() => { turn += 1; });
          if (seen.length < 2) return;
          console.log(process.argv[2], seen.sort().join());
          process.exit(0);
        };
        fs.watch('f', on('a'));
        fs.watch('f', on('b'));
        console.log(process.argv[2], 'ready');
      `,
      'project/f': '0',
    },
  },
  code: `
    const fs = require('fs');
    const { exec } = require('child_process');
    const run = (name) => new Promise((resolve) => {
      const child = exec('node child.js ' + name, (error, stdout) => resolve(stdout));
      child.stdout.once('data', () => setTimeout(() => fs.appendFileSync('f', name), 300));
    });
    (async () => {
      console.log(await run('one'));
      console.log(await run('two'));
    })();
  `,
} satisfies ParityCase;
