import type { ParityCase } from '../../src/types.ts';

/**
 * Cooked INTR kills the program (SIGINT): its stdin never ends, no `end` or `exit`
 * listener runs; INTR drops its write's unflushed echo, so only `^C` remains (ADR-0619).
 */
const c: ParityCase = {
  kind: 'tty-keys',
  expected: '^C',
  ttyKeys: ['ab\x03'],
  ttyInterrupt: true,
  code: `
    process.stdin.resume();
    process.stdin.on('end', () => console.log('END'));
    process.on('exit', () => console.log('EXIT'));
    console.log('__RIFTY_TTY_STEP__');
  `,
};

export default c;
