import type { ParityCase } from '../../src/types.ts';

const exercise = `
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { once } = require('node:events');

async function exercise(node, sync) {
  async function run(stdio, label, fd) {
    const args = ['leaf.cjs', label];
    if (sync) {
      const child = spawnSync(node, args, { stdio });
      if (fd !== undefined) fs.closeSync(fd);
      console.log(label, JSON.stringify([child.status, child.output]));
    } else {
      const child = spawn(node, args, { stdio });
      if (fd !== undefined) fs.closeSync(fd);
      const [status] = await once(child, 'close');
      console.log(label, JSON.stringify([status, child.stdio]));
    }
  }
  for (const slots of [[0,1,2], [0,2,1], [0,1,1], [0,2,2]]) {
    await run(slots, (sync ? 'sync' : 'async') + slots.join(''));
  }
  fs.writeFileSync('log', 'before:');
  const fd = fs.openSync('log', 'a');
  fs.writeSync(fd, 'parent:');
  await run([0,fd,'ignore'], 'file', fd);
  console.log('contents', JSON.stringify(fs.readFileSync('log', 'utf8')));
}
`;

export default {
  kind: 'child-worker',
  // The harness constructs five direct children, main and the five sync children it serves.
  // The asynchronous children of main are launched within its own Worker.
  expectedPhysicalWorkers: 11,
  stderr: true,
  code: `${exercise}
exercise('node', false).then(() => spawn('node', ['main.cjs'], { stdio: 'inherit' }));
`,
  setup: {
    files: {
      'main.cjs': `${exercise}
exercise(process.execPath, false).then(() => exercise(process.execPath, true));
`,
      'leaf.cjs': `
const fs = require('node:fs');
fs.writeSync(1, 'OUT-' + process.argv[2] + '\\n');
fs.writeSync(2, 'ERR-' + process.argv[2] + '\\n');
`,
    },
  },
} satisfies ParityCase;
