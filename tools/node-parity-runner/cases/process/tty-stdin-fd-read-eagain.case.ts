import type { ParityCase } from '../../src/types.ts';

/** Node's reading: once `process.stdin` exists on a TTY, an `fs.read(0)` with no input fails. */
const NODE = 'got EAGAIN 0';

/**
 * `fs.read(0)` with no input after `process.stdin` exists (here unreferenced). Declared ceiling,
 * pinned to Node's exact reading: rifty's read waits for the key (compat process.md ⚠️, backlog
 * terminal/tty-stdin-fd-nonblocking.md). A Node transcript other than `NODE` fails the row.
 */
const c: ParityCase = {
  kind: 'tty-keys',
  nodeDeclared: (stdout) =>
    stdout.replace(/\r\n/gu, '\n').trim() === NODE
      ? 'x\ngot ok 2'
      : `node reading changed, not ${JSON.stringify(NODE)}:\n${stdout}`,
  ttyKeys: ['x\r'],
  code: `
    process.stdin.unref();
    require('fs').read(0, Buffer.alloc(32), 0, 32, null, (e, n) => {
      console.log('got', e ? e.code : 'ok', String(n));
    });
    setTimeout(() => process.stdout.write('__RIFTY_TTY_STEP__\\n'), 100).unref();
  `,
};

export default c;
