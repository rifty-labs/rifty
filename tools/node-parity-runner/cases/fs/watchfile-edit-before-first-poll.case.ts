import type { ParityCase } from '../../src/types.ts';

/**
 * `fs.watchFile`: an edit soon after registration, before the first poll (probed v24: `1->2`, `prev`
 * the file as it was, not zeros), and an untouched file (no call). rifty's base is its read at
 * registration; without it the first answered read compared with itself and the edit went untold.
 * Node's first stat is asynchronous, so the edit waits for the zeroed call of a missing file watched
 * after it, whose poll is 50 times as frequent. A stalled poll comes late, never different. Then a
 * quiet window of several polls: an unchanged stat reported adds calls.
 */
const c: ParityCase = {
  cwd: '/app',
  setup: { files: { 'app/edited.txt': '1', 'app/kept.txt': 'k' } },
  code: `
    const fs = require('node:fs');
    // timers/promises: keepalive-counted on the rifty side (harness drain caps at 1s).
    const { setTimeout: sleep } = require('node:timers/promises');
    const calls = [];
    let wake = () => {};
    const tell = (name) => (curr, prev) => {
      calls.push(name + ' ' + prev.size + '->' + curr.size + ' prevMtime0=' + (prev.mtimeMs === 0));
      wake();
    };
    fs.watchFile('edited.txt', { interval: 500 }, tell('edited'));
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
