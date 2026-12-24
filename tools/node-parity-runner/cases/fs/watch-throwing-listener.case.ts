import type { ParityCase } from '../../src/types.ts';

/** A listener that throws: each event is delivered once, to every other watcher too. */
export default {
  cwd: '/project',
  drainCapMs: 10_000,
  code: `
    const fs = require('fs');
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const thrown = new Set();
    let late = 0;
    let settled = false;
    process.on('uncaughtException', (error) => {
      thrown.add(error.message);
      if (settled) late += 1;
    });
    (async () => {
      fs.mkdirSync('src');
      fs.writeFileSync('src/m.ts', '0');
      const seen = new Set();
      const watchers = [
        fs.watch('src/m.ts', () => { throw new Error('file'); }),
        fs.watch('src', (event, name) => { seen.add('dir ' + name); throw new Error('dir'); }),
        fs.watch('src/m.ts', () => seen.add('second file')),
      ];
      await sleep(300);
      fs.appendFileSync('src/m.ts', 'x');
      fs.writeFileSync('src/a.ts', '');
      fs.writeFileSync('src/b.ts', '');
      await sleep(700);
      settled = true;
      await sleep(700);
      console.log([...seen].sort().join(), 'thrown', [...thrown].sort().join(), 'late', late);
      for (const watcher of watchers) watcher.close();
    })();
  `,
} satisfies ParityCase;
