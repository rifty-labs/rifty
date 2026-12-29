import type { ParityCase } from '../../src/types.ts';

/** A numeric flag is an int32, or refused before the file is touched. */
const c: ParityCase = {
  code: `
    const fs = require('node:fs');
    const { O_WRONLY, O_CREAT, O_TRUNC, O_SYNC } = fs.constants;
    const write = O_WRONLY | O_CREAT | O_TRUNC;
    (async () => {
      for (const flag of [2 ** 32 + write, 2 ** 32 + write + O_SYNC, 2 ** 31, -(2 ** 31) - 1, 2 ** 53, NaN, Infinity, 1.5, 0]) {
        fs.writeFileSync('f', 'mine');
        const uses = {
          openSync: () => fs.closeSync(fs.openSync('f', flag)),
          writeFileSync: () => fs.writeFileSync('f', 'x', { flag }),
          readFileSync: () => fs.readFileSync('f', { flag }),
          'promises.writeFile': () => fs.promises.writeFile('f', 'x', { flag }),
          'promises.open': async () => (await fs.promises.open('f', flag)).close(),
          open: () => new Promise((resolve, reject) => fs.open('f', flag, (e) => (e ? reject(e) : resolve()))),
        };
        for (const [name, use] of Object.entries(uses))
          try { await use(); console.log(flag, name, 'ok'); } catch (e) { console.log(flag, name, e.name, e.code, e.message); }
        console.log(fs.readFileSync('f', 'utf8'));
      }
    })();
  `,
};

export default c;
