import type { ParityCase } from '../../src/types.ts';

/** Every name, value and their order; rifty spells most of them from one list (http2-constants.ts). */
const c: ParityCase = {
  code: `
    const { constants } = require('node:http2');
    for (const [name, value] of Object.entries(constants)) console.log(name, typeof value, value);
  `,
};

export default c;
