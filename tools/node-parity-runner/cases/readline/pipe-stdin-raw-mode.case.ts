import type { ParityCase } from '../../src/types.ts';

/**
 * A piped stdin has no `setRawMode`. readline over it: line mode to a pipe stdout; terminal mode to
 * a TTY-like output (the Workbench case: stdout a terminal, stdin not), where Node's Interface
 * calls `input.setRawMode` only if it is a function and echoes and edits the line itself.
 */
const c: ParityCase = {
  stdin: [new TextEncoder().encode('ab\x7fc\r')],
  code: `
    const readline = require('node:readline');
    const { Writable } = require('node:stream');
    const stdin = process.stdin;
    console.log(typeof stdin.setRawMode, 'setRawMode' in stdin, !!stdin.isTTY, stdin.isRaw);
    const plain = readline.createInterface({ input: stdin, output: process.stdout });
    console.log('pipe stdout terminal', plain.terminal);
    plain.close();
    const bytes = [];
    const tty = new Writable({ write(c, e, cb) { bytes.push(String(c)); cb(); } });
    tty.isTTY = true;
    tty.columns = 40;
    let rl;
    try {
      rl = readline.createInterface({ input: stdin, output: tty });
    } catch (e) {
      console.log('tty output threw', e.name, e.message);
    }
    if (rl) console.log('tty output terminal', rl.terminal);
    rl?.question('? ', (answer) => {
      console.log('answer', JSON.stringify(answer));
      console.log('wrote', JSON.stringify(bytes.join('')));
      rl.close();
    });
  `,
};

export default c;
