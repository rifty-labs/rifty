import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'tty-resize',
  code: `
    const W = require('node:tty').WriteStream;
    const s = W(0);
    const sizes = [s.getWindowSize()];
    s.on('resize', () => sizes.push(['resize', s.columns, s.rows]));
    const hold = setInterval(() => {}, 1000);
    process.once('SIGWINCH', () => {
      sizes.push(process.stdout.getWindowSize(), s.getWindowSize(), W(2).getWindowSize());
      s._refreshSize();
      s._refreshSize();
      sizes.push(s.getWindowSize());
      clearInterval(hold);
      console.log('__RIFTY_TTY_RESULT__' + JSON.stringify(sizes));
    });
    globalThis.__riftyTtyResize(121, 24);
  `,
};
export default c;
