import type { ParityCase } from '../../src/types.ts';

// A child's fd 1 is its pipe, never the parent's terminal. Declared: a writer on a pipe is refused.
const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  setup: {
    files: {
      'child.js': `
        const tty = require('node:tty');
        console.log(tty.isatty(1));
        try { tty.WriteStream(1).write('piped\\n'); } catch (e) { console.log(e.feature); }
      `,
    },
  },
  nodeDeclared: (out) => out.replace('piped', 'tty.WriteStream'),
  code: `
    require('node:process');
    const child = require('node:child_process').spawn('node', ['child.js']);
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.on('close', () => console.log('captured ' + JSON.stringify(out)));
  `,
};
export default c;
