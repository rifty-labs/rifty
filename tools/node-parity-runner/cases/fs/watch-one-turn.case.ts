import type { ParityCase } from '../../src/types.ts';

/** One write, seen by a directory's and its file's watcher started apart: both report in one turn. */
export default {
  cwd: '/project',
  drainCapMs: 10_000,
  code: `
    const fs = require('fs');
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    (async () => {
      fs.mkdirSync('src');
      fs.writeFileSync('src/m.ts', '0');
      let turn = 0;
      let seen = {};
      const on = (who) => () => {
        seen[who] ??= turn;
        setImmediate(() => { turn += 1; });
      };
      const dir = fs.watch('src', on('dir'));
      await sleep(120);
      const file = fs.watch('src/m.ts', on('file'));
      await sleep(70);
      const late = fs.watch('src/m.ts', on('late'));
      fs.symlinkSync('src/m.ts', 'link');
      const link = fs.watch('link', on('link'));
      await sleep(300);
      for (let n = 1; n <= 3; n++) {
        seen = {};
        fs.appendFileSync('src/m.ts', 'x');
        await sleep(600);
        console.log(n, Object.keys(seen).sort().join(), 'turns', new Set(Object.values(seen)).size);
      }
      dir.close();
      file.on('change', () => late.close());
      seen = {};
      fs.appendFileSync('src/m.ts', 'x');
      await sleep(600);
      console.log('dir closed, late closed by file', Object.keys(seen).sort().join());
      file.close();
      link.close();
    })();
  `,
} satisfies ParityCase;
