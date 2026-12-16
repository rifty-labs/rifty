import type { ParityCase } from '../../src/types.ts';

// Inside an I/O callback, a one-shot's rounds against the next two check phases.
const c: ParityCase = {
  setup: { files: { 'input.txt': 'x' } },
  code: `
    const z = require('node:zlib');
    require('node:fs').readFile('input.txt', (err, input) => {
      if (err) throw err;
      const log = [];
      z.deflate(input, (err, bytes) => {
        if (err) throw err;
        console.log(...log, z.inflateSync(bytes).toString());
      });
      setImmediate(() => log.push('first'));
      setImmediate(() => setImmediate(() => log.push('second')));
    });
  `,
};
export default c;
