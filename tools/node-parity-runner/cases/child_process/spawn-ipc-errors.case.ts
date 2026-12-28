import type { ParityCase } from '../../src/types.ts';

export default {
  code: `
const cp = require('node:child_process');
const { execPath } = require('node:process');
for (const method of ['spawnSync','execFileSync','spawn','fork']) {
  const pipes = ['pipe', 'pipe', 'pipe', 'ipc'];
  if (!method.endsWith('Sync')) pipes.push('ipc');
  for (const stdio of [pipes, ['ipc', 'ipc']]) {
    try { cp[method](execPath, [], { stdio }); }
    catch (e) { console.log(method, e.name, e.code, e.message); }
  }
}
`,
} satisfies ParityCase;
