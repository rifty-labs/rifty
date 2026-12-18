import type { ParityCase } from '../../src/types.ts';

/**
 * Terminal-mode control keys: Ctrl+C emits `'SIGINT'` when listened (else closes), Ctrl+Z emits
 * `'SIGTSTP'` when listened (else Node stops the process: compat ❌, job control), Ctrl+D on an
 * empty line closes, on text deletes; `close()` restores raw mode on an input that has it.
 */
const c: ParityCase = {
  code: `
    const readline = require('node:readline');
    const { PassThrough, Writable } = require('node:stream');
    const log = (...a) => console.log(...a.map((x) => JSON.stringify(x)));
    const tick = () => new Promise((r) => setImmediate(r));
    const make = () => {
      const input = new PassThrough();
      const modes = [];
      input.isRaw = false;
      input.setRawMode = (m) => { modes.push(m); input.isRaw = m; return input; };
      const output = new Writable({ write(_c, _e, cb) { cb(); } });
      const rl = readline.createInterface({ input, output, terminal: true });
      rl.on('close', () => log('close', modes));
      return { input, rl, modes };
    };
    (async () => {
      const a = make();
      a.rl.on('SIGINT', () => log('SIGINT', a.rl.line));
      a.rl.on('SIGTSTP', () => log('SIGTSTP', a.rl.line, a.modes));
      a.input.write('ab\\x03');
      await tick();
      a.input.write('\\x1a');
      await tick();
      a.input.write('\\x04');
      await tick();
      log('after ctrl-d on text', a.rl.line, a.rl.closed);
      a.input.write('\\x01\\x04\\x04\\x04');
      await tick();
      log('emptied', a.rl.line, a.rl.closed);
      const b = make();
      b.input.write('xy\\x03');
      await tick();
      log('no listener', b.rl.closed);
    })();
  `,
};

export default c;
