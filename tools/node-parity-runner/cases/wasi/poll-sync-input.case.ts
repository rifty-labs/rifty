import { syncChildCase } from '../../src/sync-child-case.ts';
import { WASI_POLL_JS } from './poll-guest.ts';

const CHILD = `${WASI_POLL_JS}
console.log(JSON.stringify(poll([{ read: 0 }])));`;

// `spawnSync`'s `input`: its end is seen with the data only once all the rest fits the socket.
export default syncChildCase(
  `
const { spawnSync } = require('node:child_process');
for (const size of [0, 146176, 146177, 250000]) {
  const { stdout, status } = spawnSync('node', ['child.cjs'], { input: Buffer.alloc(size, 97) });
  console.log(size, status, String(stdout));
}
`,
  { expectedPhysicalWorkers: 5, setup: { files: { 'child.cjs': CHILD } } },
);
