import type { ParityCase } from '../../src/types.ts';

/** ADR-0623: what a program deletes from a builtin and adds to it, a thread of its own does not meet. */
export default {
  kind: 'worker-env',
  expectedPhysicalWorkers: 1,
  setup: {
    files: {
      'own.mjs': `import * as os from 'node:os';
import { parentPort } from 'node:worker_threads';
parentPort.postMessage([typeof os.arch, 'added' in os]);`,
    },
  },
  code: `
const os = require('os');
const { Worker } = require('worker_threads');
const { arch } = os;
delete os.arch;
os.added = 1;
new Worker('./own.mjs').on('message', (names) => console.log(names)).on('exit', () => {
  os.arch = arch;
  delete os.added;
});
`,
} satisfies ParityCase;
