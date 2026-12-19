import type { ParityCase } from '../../src/types.ts';

/**
 * `unref()` moves only the stream's own hold: an `fs.read(0)` already waiting keeps the program
 * until its callback (a libuv fs request, not the TTY handle) (#915 R5).
 */
const c: ParityCase = {
  kind: 'tty-keys',
  expected: 'x\ngot ok 2\n',
  ttyKeys: ['x\r'],
  code: `
    require('fs').read(0, Buffer.alloc(32), 0, 32, null, (e, n) => {
      console.log('got', e ? e.code : 'ok', String(n));
    });
    setTimeout(() => {
      process.stdin.unref();
      setTimeout(() => process.stdout.write('__RIFTY_TTY_STEP__\\n'), 80).unref();
    }, 30);
  `,
};

export default c;
