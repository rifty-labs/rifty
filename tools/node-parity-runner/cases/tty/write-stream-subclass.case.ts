import type { ParityCase } from '../../src/types.ts';

// A subclass's hooks run, and its own socket members are read. Text alone is logged: a CI's env
// makes Node colour values.
const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  code: `
    const { WriteStream } = require('node:tty');
    const calls = [];
    class Marked extends WriteStream {
      get bytesWritten() { return 42; }
      _write(chunk, encoding, done) { super._write('<' + chunk + '>', encoding, done); }
      _destroy(error, done) { calls.push('_destroy'); super._destroy(error, done); }
    }
    const w = new Marked(1);
    w.write('x', () => calls.push('written'));
    w.on('close', (failed) => console.log([w.bytesWritten, failed, calls].join(' ')));
    w.destroy();
  `,
};
export default c;
