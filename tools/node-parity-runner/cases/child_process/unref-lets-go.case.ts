import type { ParityCase } from '../../src/types.ts';

/** After `unref()` nothing of a running child holds its parent: neither its pipes nor what runs it. */
export default {
  code: `
const started = Date.now();
require('node:child_process')
  .spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { stdio: 'ignore' })
  .unref();
setTimeout(() => {}, 300);
process.on('exit', () => console.log('held by the child:', Date.now() - started > 4000));
`,
} satisfies ParityCase;
