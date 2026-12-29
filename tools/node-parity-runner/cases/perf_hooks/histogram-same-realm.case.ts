import type { ParityCase } from '../../src/types.ts';
import { READINGS } from './histogram-owner-program.ts';

/** In a child of the parent's own thread: over the child's timers and `argv`, and the parent's stay its own. */
export default {
  cwd: '/project',
  stdin: [],
  setup: { files: { 'project/readings.cjs': READINGS } },
  code: `
const { createHistogram } = require('node:perf_hooks');
const mine = createHistogram();
mine.record(7);
const child = require('child_process').spawn('node', ['readings.cjs', '--port=2']);
let out = '';
let err = '';
child.stdout.on('data', (data) => { out += data; });
child.stderr.on('data', (data) => { err += data; });
child.on('close', (code, signal) => {
  console.log(JSON.stringify([out, err, code, signal]), mine.count, mine.max);
});
`,
} satisfies ParityCase;
