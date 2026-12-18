import type { ParityCase } from '../../src/types.ts';

/**
 * A TTY `process.stdin` (and fd 0) is writable: `tty.ReadStream` holds fd 0 read-write, so a
 * prompt written to it reaches the terminal, after `^D` too (ADR-0619).
 */
const c: ParityCase = {
  kind: 'tty-keys',
  expected: 'Sync> Prompt> write ok\nyes\nline "yes\\n"\nend true\nlatelate ok\nclose\n',
  ttyKeys: ['yes\r', '\x04'],
  code: `
    const { stdin, stdout } = process;
    stdin.setEncoding('utf8');
    stdin.on('error', (e) => console.log('error', e.code));
    stdin.on('data', (line) => {
      console.log('line', JSON.stringify(line));
      stdout.write('__RIFTY_TTY_STEP__\\n');
    });
    stdin.on('end', () => {
      console.log('end', String(stdin.writable));
      stdin.write('late', (e) => console.log('late', e?.code ?? 'ok'));
    });
    stdin.on('close', () => console.log('close'));
    require('node:fs').writeSync(0, 'Sync> ');
    stdin.write('Prompt> ', (e) => {
      console.log('write', e?.code ?? 'ok');
      stdout.write('__RIFTY_TTY_STEP__\\n');
    });
  `,
};

export default c;
