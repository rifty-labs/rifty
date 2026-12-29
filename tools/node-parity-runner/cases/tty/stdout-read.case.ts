import type { ParityCase } from '../../src/types.ts';

// WriteStream.prototype's `_read` refuses by name. Reading a terminal stdout never reaches it.
const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  code: `
    const { PassThrough } = require('node:stream');
    const seen = [];
    process.on('uncaughtException', (e) => seen.push('uncaught ' + e.message));
    for (const s of [process.stdout, process.stderr]) {
      s.on('error', (e) => seen.push('error ' + e.message));
      seen.push(s.read(), s.read(0), s.on('data', () => {}) === s, s.on('readable', () => {}) === s,
        s.resume() === s, s.pause() === s, typeof s.pipe(new PassThrough()));
      seen.push(Object.keys(s).filter((key) => /cursor|clear|window/i.test(key)));
    }
    setTimeout(() => {
      for (const s of [process.stdout, process.stderr]) seen.push(s.destroyed, s.writable), s.unref();
      console.log(JSON.stringify(seen));
    }, 50);
  `,
};
export default c;
