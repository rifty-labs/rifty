import type { ParityCase } from '../../src/types.ts';

/**
 * Non-terminal Interface (what npm's `read`, promzard and line readers use): lines split across
 * chunks, `\r\n` across chunks with `crlfDelay`, `question` while lines queue, `pause`/`resume`
 * events, `prompt()` without a TTY, `write()`, `close()` order and `'close'` after end.
 */
const c: ParityCase = {
  code: `
    const readline = require('node:readline');
    const { PassThrough, Writable } = require('node:stream');
    const log = (...a) => console.log(...a.map((x) => JSON.stringify(x)));
    const input = new PassThrough();
    let out = '';
    const output = new Writable({ write(c, _e, cb) { out += c; cb(); } });
    // \`crlfDelay: Infinity\`: a \\r and its \\n chunks apart join on any scheduling (100 ms default: timing).
    const rl = readline.createInterface({ input, output, prompt: 'P> ', crlfDelay: Infinity });
    log('terminal', rl.terminal, 'line', rl.line, 'cursor', rl.cursor);
    for (const e of ['line', 'pause', 'resume', 'close', 'SIGINT', 'history'])
      rl.on(e, (...a) => log('event', e, ...a));
    const tick = () => new Promise((r) => setImmediate(r));
    (async () => {
      rl.prompt();
      log('prompt out', out);
      input.write('one\\ntw');
      await tick();
      input.write('o\\r');
      await tick();
      input.write('\\nthree\\r\\n');
      await tick();
      rl.question('Q? ', (a) => log('answer', a, rl.line));
      log('question out', out);
      input.write('ans\\n');
      await tick();
      rl.pause();
      rl.pause();
      rl.resume();
      rl.write('written\\n');
      await tick();
      log('getPrompt', rl.getPrompt());
      rl.setPrompt('N> ');
      log('getPrompt', rl.getPrompt());
      input.end('tail');
      await tick();
      await tick();
      log('closed', rl.closed, 'out', out);
      try { rl.question('late', () => {}); } catch (e) { log('late question', e.code, e.message); }
    })();
  `,
};

export default c;
