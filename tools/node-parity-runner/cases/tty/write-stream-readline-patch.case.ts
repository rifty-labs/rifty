import type { ParityCase } from '../../src/types.ts';

// The cursor methods call the public readline module's: a program's wrapper sees its receiver.
const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  code: `
    const readline = require('node:readline');
    const { clearLine } = readline;
    readline.clearLine = function (stream, dir, done) {
      return this.cursorTo(stream, 0) && clearLine(stream, dir, done);
    };
    console.log(String(process.stdout.clearLine(0)));
    console.log(String(require('node:tty').WriteStream(1).clearLine(1)));
  `,
};
export default c;
