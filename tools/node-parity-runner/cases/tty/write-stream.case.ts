import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  code: `
    const { WriteStream } = require('node:tty');
    const { Duplex } = require('node:stream');
    const fs = require('node:fs');
    const out = process.stdout;
    const log = (...a) => out.write(JSON.stringify(a) + '\\n');
    const w = new WriteStream(1);
    const zero = WriteStream(0);
    const err = new WriteStream(2);
    for (const s of [zero, w, err]) {
      log(s !== out, s instanceof WriteStream, s instanceof Duplex, s.isTTY, 'fd' in s,
          s.readable, s.writable, s.readableHighWaterMark, s.writableHighWaterMark,
          s.allowHalfOpen, s.unref() === s, s.ref() === s, s.getColorDepth({TERM:'xterm-256color'}),
          s.hasColors(256, {TERM:'xterm-256color'}), s.columns === out.columns, s.rows === out.rows);
    }
    err.write('stderr\\n');
    const calls = [];
    out.write('A', () => calls.push('A'));
    zero.write('B', () => calls.push('B'));
    w.write(Buffer.from('C'), () => calls.push('C'));
    out.write('D', () => calls.push('D'));
    w.cursorTo(1, 2);
    w.moveCursor(-1, 1);
    w.clearLine(-1);
    w.clearScreenDown();
    w.on('finish', () => {
      log('finish', calls, w.writableFinished, w.readable, w.destroyed);
      fs.writeSync(1, 'after end');
      w.destroy();
    });
    w.on('close', (failed) => {
      log('close', failed, w.destroyed, require('tty').isatty(1));
      fs.writeSync(1, 'after destroy');
      out.write(' still open\\n');
    });
    w.end('E', () => calls.push('E'));
    // consola's prompt replaces _write on this stream only.
    zero._write = (data, enc, done) => { calls.push(typeof data, enc, data.toString()); done(); };
    zero.write('intercepted');
  `,
};
export default c;
