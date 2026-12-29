import type { ParityCase } from '../../src/types.ts';
import { READINGS } from './histogram-owner-program.ts';

/** In a thread of the program: its own event loop is watched, and the monitor left on lets it end. */
export default {
  kind: 'worker-env',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'readings.cjs': READINGS } },
  code: `
const { Worker } = require('worker_threads');
new Worker('./readings.cjs')
  .on('message', (text) => console.log(text))
  .on('exit', (code) => console.log('exit', code));
`,
} satisfies ParityCase;
