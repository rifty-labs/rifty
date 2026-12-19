import type { ParityCase } from '../../src/types.ts';

/**
 * `unref()` then `ref()` on a raw TTY stdin: only the restored hold keeps the program until its
 * unreferenced timer fires and asks for the key (#915 R5). A key right after an exiting program's
 * last write can race its exit; the unreferenced 200 ms timer cannot.
 */
const c: ParityCase = {
  kind: 'tty-keys',
  expected: 'key 78\n',
  ttyKeys: ['x'],
  code: `
    const stdin = process.stdin;
    if (stdin.isTTY) {
      stdin.setRawMode(true);
      stdin.resume();
      stdin.unref();
      stdin.ref();
      stdin.once('data', (key) => {
        console.log('key', key.toString('hex'));
        stdin.pause();
      });
    }
    setTimeout(() => process.stdout.write('__RIFTY_TTY_STEP__\\n'), 200).unref();
  `,
};

export default c;
