import type { ParityCase } from '../../src/types.ts';

/**
 * `fs.watchFile`: an edit soon after registration, before the first poll (probed v24: `1->2`, `prev`
 * the file as it was, not zeros), and an untouched file (no call). E05: rifty's base read at
 * registration; without it the first answered read compared with itself and the edit went untold.
 * The edit waits for the listener, not a window: a stalled poll comes late, never different. Then a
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
    fs.watchFile('edited.txt', { interval: 100 }, tell('edited'));
    fs.watchFile('kept.txt', { interval: 100 }, tell('kept'));
    (async () => {
      await sleep(20);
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
