import type { ParityCase } from '../../src/types.ts';

/** A tick's error belongs to the process whose `nextTick` it was, not to the one active at the drain. */
export default {
  kind: 'exec-sync',
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.js': `
process.on('uncaughtException', (error) => require('node:fs').appendFileSync('log', 'child heard ' + error.message));
process.nextTick(() => { throw new Error('from a tick'); });
`,
    },
  },
  code: `
const { execSync } = require('node:child_process');
const fs = require('node:fs');
process.on('uncaughtException', (error) => console.log('parent heard', error.message));
fs.writeFileSync('log', '');
execSync('node child.js');
setTimeout(() => console.log(fs.readFileSync('log', 'utf8')), 50);
`,
} satisfies ParityCase;
