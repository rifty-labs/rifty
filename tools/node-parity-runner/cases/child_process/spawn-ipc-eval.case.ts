import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  cwd: '/project',
  code: `
const { spawn } = require('node:child_process');
const source = "process.once('message', m => process.send({value:m.value + 1n}))";
(async () => {
  for (const args of [['-e', source], ['-']]) {
    const child = spawn('node', args, {
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'], serialization: 'advanced',
    });
    child.once('message', m => console.log(typeof m.value, String(m.value)));
    child.stdin.end(args.length === 1 ? source : '');
    child.send({value:3n});
    console.log(await new Promise(resolve => child.once('close', resolve)));
  }
})().catch(e => console.log(e.message));
`,
} satisfies ParityCase;
