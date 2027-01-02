import type { ParityCase } from '../../src/types.ts';

/**
 * `fs.watchFile` on a missing file: the zeroed call comes after the first stat (libuv fs-poll), not at
 * the first interval; a file created before the first poll is then a second call (probed v24:
 * `x->x`, `x->3`). No step waits out a time: the file is created once the zeroed call of a missing
 * file watched after it came (Node: one pool thread, stats in the order asked); the call that tells
 * it ends the case. A zeroed call left to the first poll meets the file there (the marker's shorter interval
 * comes first): `x->3` alone.
 */
const c: ParityCase = {
  cwd: '/app',
  drainCapMs: 10_000,
  setup: { files: { 'app/.keep': '' } },
  code: `
    process.env.UV_THREADPOOL_SIZE = '1';
    const fs = require('node:fs');
    const shape = (s) => (s.isFile() ? String(s.size) : 'x');
    const calls = [];
    let wake = () => {};
    fs.watchFile('late.txt', { interval: 100 }, (curr, prev) => {
      calls.push(shape(prev) + '->' + shape(curr));
      wake();
    });
    // Node read it at its first pool job. Left set, it is the runner's own and every later case's.
    delete process.env.UV_THREADPOOL_SIZE;
    (async () => {
      await new Promise((r) => fs.watchFile('marker.txt', { interval: 10 }, r));
      fs.unwatchFile('marker.txt');
      fs.writeFileSync('late.txt', '333');
      while (!calls.includes('x->3')) await new Promise((r) => (wake = r));
      fs.unwatchFile('late.txt');
      console.log(calls.join('\\n'));
    })();
  `,
};

export default c;
