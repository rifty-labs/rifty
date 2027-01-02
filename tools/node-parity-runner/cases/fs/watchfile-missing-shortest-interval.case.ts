import type { ParityCase } from '../../src/types.ts';

/**
 * `fs.watchFile` on a missing file with an interval due as soon as the zeroed call (0, 1), the file
 * there before any poll: `x->x`, then `x->3` (probed v24). A poll before the zeroed call tells the
 * file first, then "missing" of a file that is there: `x->3`, `x->x`, `3->3`.
 * Node's first stat is a pool job: the rename asked for after it (one pool thread, in the order
 * asked) brings the file once it ran. rifty's is its read in the call.
 */
const c: ParityCase = {
  cwd: '/app',
  drainCapMs: 10_000,
  setup: { files: { 'app/ready0': '333', 'app/ready1': '333' } },
  code: `
    process.env.UV_THREADPOOL_SIZE = '1';
    const fs = require('node:fs');
    const shape = (s) => (s.isFile() ? String(s.size) : 'x');
    (async () => {
      for (const interval of [0, 1]) {
        const file = 'late' + interval;
        const calls = [];
        const told = new Promise((resolve) => {
          fs.watchFile(file, { interval }, (curr, prev) => {
            calls.push(shape(prev) + '->' + shape(curr));
            if (curr.isFile()) resolve();
          });
        });
        fs.rename('ready' + interval, file, () => {});
        // Node read it at its first pool job. Left set, it is the runner's own and every later case's.
        delete process.env.UV_THREADPOOL_SIZE;
        await told;
        // A second file's call, asked for after: a late "missing" of the first comes before it.
        await new Promise((resolve) => fs.watchFile('marker' + interval, { interval }, resolve));
        fs.unwatchFile('marker' + interval);
        fs.unwatchFile(file);
        console.log(interval, calls.join(' '));
      }
    })();
  `,
};

export default c;
