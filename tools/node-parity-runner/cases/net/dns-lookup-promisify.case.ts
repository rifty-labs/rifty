/** `util.promisify(dns.lookup)` resolves `{ address, family }`. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const { promisify } = require('node:util');
    const lookup = promisify(require('node:dns').lookup);
    (async () => {
      console.log(await lookup('127.0.0.1'), await lookup('::1'));
      const { address, family } = await lookup('127.0.0.1', {});
      console.log(address, family, Object.keys(require('node:dns').lookup));
    })();
  `,
};

export default c;
