import { syncChildCase } from '../../src/sync-child-case.ts';

/** `util._extend`, `util.isArray`: they work, and each warns once. */
export default syncChildCase(
  `
const util = require('node:util');
process.on('warning', (warning) => console.log(warning.name, warning.code, warning.message));
const target = { a: 1 };
console.log(util._extend(target, { b: 2, a: 3 }) === target, target, util._extend(target, null) === target);
console.log(util._extend(target, 'text') === target, target);
console.log(util.isArray([]), util.isArray({}), util.isArray(), [[1], 2].map(util.isArray));
`,
  { expectedPhysicalWorkers: 1 },
);
