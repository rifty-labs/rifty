import type { ParityCase } from '../../src/types.ts';

/**
 * `fs.watchFile`: an edit soon after registration, before the first poll (probed v24: `1->2`, `prev`
 * the file as it was, not zeros), and an untouched file (no call). rifty's base is its read at
 * registration; without it the first answered read compared with itself and the edit went untold.
 * Node's first stat is asynchronous: the edit waits for the zeroed call of a missing file watched
 * after it, made by Node after that file's first stat (one pool thread: in the order asked), by rifty
 * at its first poll, the earlier timer.
 * A stalled poll comes late, never different. Then a quiet window of several polls: an unchanged stat
 * reported, or the edit told again, adds calls.
 */
const c: ParityCase = {
  cwd: '/app',
  // The watchers stand beside the awaits: a late poll is not cut off.
  drainCapMs: 10_000,
  setup: { files: { 'app/edited.txt': '1', 'app/kept.txt': 'k' } },
  code: `
    process.env.UV_THREADPOOL_SIZE = '1';
    const fs = require('node:fs');
    // timers/promises: keepalive-counted on the rifty side (harness drain caps at 1s).
    const { setTimeout: sleep } = require('node:timers/promises');
    const calls = [];
    let wake = () => {};
    const tell = (name) => (curr, prev) => {
      calls.push(name + ' ' + prev.size + '->' + curr.size + ' prevMtime0=' + (prev.mtimeMs === 0));
      wake();
    };
    fs.watchFile('edited.txt', { interval: 100 }, tell('edited'));
    fs.watchFile('kept.txt', { interval: 100 }, tell('kept'));
    (async () => {
      await new Promise((r) => fs.watchFile('missing.txt', { interval: 10 }, r));
      fs.unwatchFile('missing.txt');
      fs.writeFileSync('edited.txt', '22');
      while (calls.length === 0) await new Promise((r) => (wake = r));
      await sleep(300);
      fs.unwatchFile('edited.txt');
      fs.unwatchFile('kept.txt');
      console.log(calls.join('\\n'));
    })();
  `,
};

export default c;
