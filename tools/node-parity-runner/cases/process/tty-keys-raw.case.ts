import type { ParityCase } from '../../src/types.ts';

/**
 * Terminal stdin is a tty.ReadStream; raw mode hands every key over unechoed and
 * unbuffered, ^C / ^D / CR as bytes (ADR-0619).
 */
const c: ParityCase = {
  kind: 'tty-keys',
  expected:
    '{"isTTY":true,"readStream":true,"writeStreams":[true,true],"isatty":[true,true,true,false],"isRaw":false,"own":true,"setRawMode":"function"}\n' +
    '[true,true]\n' +
    '[false,"61 03 04 0d 1b5b41 c3a9"]\n',
  ttyKeys: ['a', '\x03', '\x04', '\r', '\x1b[A', 'é'],
  code: `
    const tty = require('node:tty');
    const { stdin, stdout, stderr } = process;
    console.log(JSON.stringify({
      isTTY: stdin.isTTY,
      readStream: stdin instanceof tty.ReadStream,
      writeStreams: [stdout instanceof tty.WriteStream, stderr instanceof tty.WriteStream],
      isatty: [0, 1, 2, 3].map((fd) => tty.isatty(fd)),
      isRaw: stdin.isRaw,
      own: Object.prototype.hasOwnProperty.call(stdin, 'isRaw'),
      setRawMode: typeof stdin.setRawMode,
    }));
    console.log(JSON.stringify([stdin.setRawMode(true) === stdin, stdin.isRaw]));
    const got = [];
    stdin.on('data', (chunk) => {
      got.push(chunk.toString('hex'));
      if (got.length < 6) return void stdout.write('__RIFTY_TTY_STEP__\\n');
      console.log(JSON.stringify([stdin.setRawMode(false).isRaw, got.join(' ')]));
      stdin.pause();
    });
    stdout.write('__RIFTY_TTY_STEP__\\n');
  `,
};

export default c;
