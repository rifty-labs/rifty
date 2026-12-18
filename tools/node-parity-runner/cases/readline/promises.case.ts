import type { ParityCase } from '../../src/types.ts';

/**
 * `node:readline/promises`: `question()` resolving and aborting through a signal, and the
 * `Readline` cursor helper queueing and committing its bytes; `readline.promises` is the same module.
 */
const c: ParityCase = {
  code: `
    const readline = require('node:readline');
    const rlp = require('node:readline/promises');
    const { PassThrough, Writable } = require('node:stream');
    const log = (...a) => console.log(...a.map((x) => JSON.stringify(x)));
    log('same', readline.promises === rlp, Object.keys(rlp).sort());
    const input = new PassThrough();
    let out = '';
    const output = new Writable({ write(c, _e, cb) { out += c; cb(); } });
    const rl = rlp.createInterface({ input, output });
    (async () => {
      const answer = rl.question('Name? ');
      input.write('Ada\\n');
      log('answer', await answer, out);
      const ac = new AbortController();
      const aborted = rl.question('Again? ', { signal: ac.signal });
      ac.abort();
      try { await aborted; } catch (e) { log('aborted', e.name, e.code); }
      rl.close();
      out = '';
      const r = new rlp.Readline(output, { autoCommit: false });
      r.cursorTo(3).cursorTo(1, 2).moveCursor(-1, 1).clearLine(0).clearScreenDown();
      log('queued', out);
      await r.commit();
      log('committed', out);
      try { new rlp.Readline({}); } catch (e) { log('bad stream', e.code); }
    })();
  `,
};

export default c;
