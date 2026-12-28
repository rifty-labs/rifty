import { syncChildCase } from '../../src/sync-child-case.ts';

export default syncChildCase(
  `
const { spawnSync } = require('node:child_process');
const stdio = ['ignore', 'pipe', 'pipe', 'ignore'];
console.log(JSON.stringify(spawnSync(process.execPath, ['-p', '1'], { stdio, encoding: 'utf8' }).output));
`,
  { expectedPhysicalWorkers: 2 },
);
