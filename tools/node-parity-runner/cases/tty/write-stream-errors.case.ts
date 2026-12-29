import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  code: `
    const fs = require('node:fs');
    const W = require('node:tty').WriteStream;
    const file = fs.openSync('plain', 'w');
    for (const fd of [-1, '1', undefined, NaN, 0.5, 2147483648, file, 123456]) {
      try { new W(fd); console.log('accepted'); }
      catch (e) {
        console.log(JSON.stringify([e instanceof RangeError, e.name, e.message, e.code, e.errno,
          e.syscall, e.info, String(e)]));
      }
    }
    fs.closeSync(file);
  `,
};
export default c;
