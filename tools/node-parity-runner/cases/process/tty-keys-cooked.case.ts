import type { ParityCase } from '../../src/types.ts';

/**
 * Cooked terminal stdin: the terminal echoes, erases, maps CR to NL, releases a
 * line on Enter or ^D, and ^D on an empty line is EOF (ADR-0619).
 */
const c: ParityCase = {
  kind: 'tty-keys',
  expected: 'ab\b \bc\nxyq^A\b \b\b \b\b \bw\n[["ac\\n","xy","w\\n"],false]\n',
  ttyKeys: ['ab\x7fc\r', 'xy\x04', 'q\x01\x7f\x17w\r', '\x04'],
  code: `
    const { stdin, stdout } = process;
    stdin.setEncoding('utf8');
    const reads = [];
    stdin.on('data', (chunk) => {
      reads.push(chunk);
      stdout.write('__RIFTY_TTY_STEP__\\n');
    });
    stdin.on('end', () => console.log(JSON.stringify([reads, stdin.isRaw])));
    stdout.write('__RIFTY_TTY_STEP__\\n');
  `,
};

export default c;
