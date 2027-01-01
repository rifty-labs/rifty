import type { ParityCase } from '../../src/types.ts';

/**
 * `fs.watchFile`: an edit soon after registration, before the first poll (probed v24: `1->2`, `prev`
 * the file as it was, not zeros), a second one, and an untouched file (no call). rifty's base is its
 * read at registration; without it the first answered read compared with itself and the edit went
 * untold.
 * No step waits out a time. Node's first stat is asynchronous: the edit waits for the zeroed call of
 * a missing file watched after it, made by Node after that file's first stat (one pool thread: in the
 * order asked), by rifty at its first poll, the earlier timer. The second edit waits for the call the
 * first one made; its own call ends the case, two polls of the untouched file later. An unchanged
 * stat reported adds a call, a base not moved on changes the second. Appended: no poll meets a
 * truncated file.
 */
const c: ParityCase = {
  cwd: '/app',
  // A ceiling: the watchers stand beside the awaits, so a late poll is not cut off.
  drainCapMs: 10_000,
  setup: { files: { 'app/edited.txt': '1', 'app/kept.txt': 'k' } },
  code: `
    process.env.UV_THREADPOOL_SIZE = '1';
    const fs = require('node:fs');
    const calls = [];
    let wake = () => {};
    const tell = (name) => (curr, prev) => {
      calls.push(name + ' ' + prev.size + '->' + curr.size + ' prevMtime0=' + (prev.mtimeMs === 0));
      if (name === 'edited') wake();
    };
    const told = () => new Promise((r) => (wake = r));
    fs.watchFile('kept.txt', { interval: 100 }, tell('kept'));
    // Node read it at its first pool job. Left set, it is the runner's own and every later case's.
    delete process.env.UV_THREADPOOL_SIZE;
    fs.watchFile('edited.txt', { interval: 100 }, tell('edited'));
    (async () => {
      await new Promise((r) => fs.watchFile('missing.txt', { interval: 10 }, r));
      fs.unwatchFile('missing.txt');
      for (const more of ['2', '3']) {
        const call = told();
        fs.appendFileSync('edited.txt', more);
        await call;
      }
      fs.unwatchFile('edited.txt');
      fs.unwatchFile('kept.txt');
      console.log(calls.join('\\n'));
    })();
  `,
};

export default c;
