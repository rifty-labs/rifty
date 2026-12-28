import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'cjs',
  code: `
const crypto = require('node:crypto');
for (const name of ['pseudoRandomBytes', 'prng', 'rng'])
  console.log(name, crypto[name] === crypto.randomBytes, Object.keys(crypto).includes(name), crypto[name](4).length);
`,
} satisfies ParityCase;
