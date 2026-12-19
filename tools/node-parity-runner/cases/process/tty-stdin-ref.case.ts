import type { ParityCase } from '../../src/types.ts';

/**
 * A TTY `process.stdin` reading raw: `unref()` lets the program end, `ref()` holds it again
 * until a key (`net.Socket#ref`/`unref`, both return the stream). The `if (isTTY)` branch of a
 * prompt library (#915 R4). Strings only: Node colours a boolean on a colour TTY (CI env), rifty
 * never does (compat process.md, "Terminal stdin is a TTY").
 */
const c: ParityCase = {
  kind: 'tty-keys',
  expected: 'unref true\nref true\nkey 78\ndone\n',
  ttyKeys: ['x'],
  code: `
    const stdin = process.stdin;
    if (stdin.isTTY) {
      stdin.setRawMode(true);
      stdin.resume();
      console.log('unref', String(stdin.unref() === stdin));
      console.log('ref', String(stdin.ref() === stdin));
      stdin.once('data', (key) => {
        console.log('key', key.toString('hex'));
        stdin.unref();
        setTimeout(() => console.log('done'), 10);
      });
    }
    process.stdout.write('__RIFTY_TTY_STEP__\\n');
  `,
};

export default c;
