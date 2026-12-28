import type { ParityCase } from '../../src/types.ts';

const kid = `
process.on('message', m => console.log('kid message', m));
process.on('disconnect', () => console.log('kid disconnect', process.connected));
console.log('kid main', process.connected);
`;

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 4,
  cwd: '/project',
  setup: {
    files: {
      'project/start-ipc.cjs': kid,
      'project/start-ipc.mjs': kid,
    },
  },
  code: `
const { spawn } = require('node:child_process');
const source = require('node:fs').readFileSync('start-ipc.cjs', 'utf8');
(async () => {
  for (const args of [['start-ipc.cjs'], ['start-ipc.mjs'], ['-e', source], ['-']]) {
    const child = spawn(process.execPath, args, { stdio: ['pipe','pipe','pipe','ipc'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stdin.end(args[0] === '-' ? source : '');
    child.send('a');
    child.disconnect();
    await new Promise(resolve => child.stdout.once('end', resolve));
    console.log(args[0], JSON.stringify(out));
  }
})();
`,
} satisfies ParityCase;
