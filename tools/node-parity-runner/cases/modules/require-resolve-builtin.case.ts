import type { ParityCase } from '../../src/types.ts';

/** `require.resolve` of a builtin answers the request as written (webpack externals compare it). */
export default {
  code: `
const Module = require('node:module');
const own = Module.createRequire(__filename);
for (const id of ['fs', 'node:fs', 'fs/promises', 'path/posix', 'process', 'node:process', 'util/types', 'sys']) {
  console.log(id, require.resolve(id), own.resolve(id), module.require('module')._resolveFilename(id, module));
}
for (const id of ['node:nope', 'nope', 'test']) {
  try { console.log(id, require.resolve(id)); } catch (e) { console.log(id, e.code); }
}
`,
} satisfies ParityCase;
