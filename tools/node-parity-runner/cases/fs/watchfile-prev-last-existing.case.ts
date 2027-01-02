import type { ParityCase } from '../../src/types.ts';

/**
 * `fs.watchFile`: removed, a poll told it, created again — `prev` of that call is the last stat
 * that existed, not the zeros (libuv fs-poll keeps it; probed v24: `1->x`, `1->3`). No step waits out
 * a time: the removal waits for the zeroed call of a missing file watched after it (Node: one pool
 * thread, so the first stat of `gone.txt`, its base, came before); each later step for the call the
 * last one made.
 */
const c: ParityCase = {
  cwd: '/app',
  drainCapMs: 10_000,
  setup: { files: { 'app/gone.txt': '1' } },
  code: `
    process.env.UV_THREADPOOL_SIZE = '1';
    const fs = require('node:fs');
    const shape = (s) => (s.isFile() ? String(s.size) : 'x');
    const calls = [];
    let wake = () => {};
    const call = () => new Promise((r) => (wake = r));
    fs.watchFile('gone.txt', { interval: 50 }, (curr, prev) => {
      calls.push(shape(prev) + '->' + shape(curr));
      wake();
    });
    // Node read it at its first pool job. Left set, it is the runner's own and every later case's.
    delete process.env.UV_THREADPOOL_SIZE;
    (async () => {
      await new Promise((r) => fs.watchFile('marker.txt', { interval: 100 }, r));
      fs.unwatchFile('marker.txt');
      let next = call();
      fs.unlinkSync('gone.txt');
      await next;
      next = call();
      fs.writeFileSync('gone.txt', '333');
      await next;
      fs.unwatchFile('gone.txt');
      console.log(calls.join('\\n'));
    })();
  `,
};

export default c;
