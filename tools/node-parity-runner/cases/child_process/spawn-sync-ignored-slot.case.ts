import { syncChildCase } from '../../src/sync-child-case.ts';

export default syncChildCase(
  `
const { spawnSync } = require('node:child_process');
const hole = ['ignore', 'pipe', 'pipe'];
hole.length = 4;
for (const stdio of [['ignore', 'pipe', 'pipe', 'ignore'], hole])
  console.log(JSON.stringify(spawnSync(process.execPath, ['-p', '1'], { stdio, encoding: 'utf8' }).output));
`,
  { expectedPhysicalWorkers: 3 },
);
