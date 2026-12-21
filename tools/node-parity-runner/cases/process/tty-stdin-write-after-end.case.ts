import type { ParityCase } from '../../src/types.ts';

/** Node's reading: a write once its write side ended too fails `EPIPE` (an own `write`). */
const NODE =
  'end write true\ncb-at-end ok\nclose\nown write true ended true\nlate write false\ndestroyed true\ncb-late EPIPE';

/**
 * A TTY `process.stdin` whose input ended (`^D`), not half-open: Node's `net.Socket`
 * `writeAfterFIN`. Declared ceiling, pinned to Node's exact reading: rifty fails the late write
 * `ERR_STREAM_WRITE_AFTER_END` (compat process.md ⚠️, backlog terminal/raw-stdin-deferred-items.md).
 * A Node transcript other than `NODE` fails the row.
 */
const c: ParityCase = {
  kind: 'tty-keys',
  nodeDeclared: (stdout) =>
    stdout.replace(/\r\n/gu, '\n').trim() === NODE
      ? NODE.replace('own write true', 'own write false').replace(
          'cb-late EPIPE',
          'cb-late ERR_STREAM_WRITE_AFTER_END',
        )
      : `node reading changed, not ${JSON.stringify(NODE)}:\n${stdout}`,
  ttyKeys: ['\x04'],
  code: `
    const s = process.stdin;
    s.on('data', () => {});
    s.on('error', (e) => console.log('error', e.code));
    s.on('close', () => console.log('close'));
    s.on('end', () => {
      console.log('end write', String(s.write('', (e) => console.log('cb-at-end', e ? e.code : 'ok'))));
      setTimeout(() => {
        console.log('own write', String(Object.hasOwn(s, 'write')), 'ended', String(s.writableEnded));
        console.log('late write', String(s.write('b', (e) => console.log('cb-late', e ? e.code : 'ok'))));
        console.log('destroyed', String(s.destroyed));
      }, 20);
    });
    process.stdout.write('__RIFTY_TTY_STEP__\\n');
  `,
};

export default c;
