import type { ParityCase } from '../../src/types.ts';

/**
 * Cooked INTR drops its write's unflushed echo, so only `^C` remains, and reaches the host as
 * SIGINT (Node dies of it: `ttyInterrupt`). The in-process program cannot die, so this case
 * claims nothing after INTR; the death itself (no `end` or `exit` listener, exit 130) is e2e
 * `owner-shell-responsive` (ADR-0619).
 */
const c: ParityCase = {
  kind: 'tty-keys',
  expected: '^C',
  ttyKeys: ['ab\x03'],
  ttyInterrupt: true,
  code: `
    process.stdin.resume();
    console.log('__RIFTY_TTY_STEP__');
  `,
};

export default c;
