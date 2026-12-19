import type { ParityCase } from '../../src/types.ts';

/**
 * A TTY `process.stdin` whose input ended (`^D`): a write once its write side ended too fails
 * `EPIPE` and destroys the stream, as Node's `net.Socket` `writeAfterFIN` (#915 R4).
 */
const c: ParityCase = {
  kind: 'tty-keys',
  expected:
    'end write true\ncb-at-end ok\nclose\nown write true ended true\nlate write false\ndestroyed true\ncb-late EPIPE\n',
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
