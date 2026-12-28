/** `DEP0174`: `util.promisify` over a function that already returns a promise. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  patchesSharedRealm: true,
  stdin: [],
  code: `
    const { promisify } = require('node:util');
    const warned = [];
    process.on('warning', (w) => warned.push([w.name, w.code, w.message].join(' ')));
    (async () => {
      const both = promisify(async (cb) => cb(null, 'value'));
      console.log(await both());
      console.log(await both());
      console.log(await promisify((cb) => { cb(null, 'thenable'); return { then() {} }; })());
      await new Promise(setImmediate);
      console.log(warned.join('\\n'));
    })();
  `,
};

export default c;
