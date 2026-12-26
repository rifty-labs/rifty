import type { ParityCase } from '../../src/types.ts';

/** `fs.fstat` of fds 0–2 on the terminal: a character device, by every form. */
const c: ParityCase = {
  kind: 'tty-keys',
  expected: 'true false false 0\n'.repeat(9),
  ttyKeys: [],
  code: `
    const fs = require('node:fs');
    // One string: a terminal colours the values by its environment.
    const say = (s) =>
      console.log([s.isCharacterDevice(), s.isFIFO(), s.isFile(), Number(s.size)].join(" "));
    (async () => {
      for (const fd of [0, 1, 2]) {
        say(fs.fstatSync(fd));
        say(fs.fstatSync(fd, { bigint: true }));
        await new Promise((done) => fs.fstat(fd, (error, s) => done(say(s ?? error))));
      }
    })();
  `,
};

export default c;
