import { syncChildCase } from '../../src/sync-child-case.ts';

/** A tick's error belongs to the process whose `nextTick` it was, not to the one active at the drain. */
export default syncChildCase(
  `
const { execSync } = require('node:child_process');
process.on('uncaughtException', (error) => console.log('parent heard', error.message));
const said = execSync('node child.js');
setTimeout(() => console.log(String(said)), 50);
`,
  {
    setup: {
      files: {
        'child.js': `
process.on('uncaughtException', (error) => console.log('child heard', error.message));
process.nextTick(() => { throw new Error('from a tick'); });
`,
      },
    },
    expectedPhysicalWorkers: 2,
  },
);
