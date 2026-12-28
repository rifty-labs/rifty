import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'cjs',
  code: `
const strict = require('node:assert/strict');
console.log(strict.strict === strict, require('node:assert').strict === strict, Object.keys(strict).includes('strict'));
`,
} satisfies ParityCase;
