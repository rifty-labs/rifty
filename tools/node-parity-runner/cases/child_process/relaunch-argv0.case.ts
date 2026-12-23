import type { ParityCase } from '../../src/types.ts';

/**
 * `process.argv[0]` is `process.execPath` in every Node process, so a CLI that starts itself again
 * (`spawn(process.argv[0], …)`: @react-router/dev) finds node from any depth.
 */
export default {
  setup: {
    files: {
      'project/thread.cjs': "console.log('thread', process.argv[0] === process.execPath);",
      'project/child.cjs': `
const cp = require('node:child_process');
const { Worker } = require('node:worker_threads');
const [level, route] = process.argv.slice(2);
console.log(level, route, process.argv[0] === process.execPath, process.argv.length);
if (level === '1') {
  cp.spawn(process.argv[0], [__filename, '2', route], { stdio: 'inherit' })
    .on('error', (e) => console.log(route, e.message))
    .on('close', () => new Worker('./thread.cjs'));
}
`,
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
const run = (route, start) => new Promise((resolve) => {
  const child = start();
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('error', (e) => { console.log(route, e.code); resolve(); });
  child.on('close', (code) => { process.stdout.write(out); console.log(route, code); resolve(); });
});
(async () => {
  console.log(process.argv[0] === process.execPath);
  await run('argv0', () => cp.spawn(process.argv[0], ['child.cjs', '1', 'argv0']));
  await run('name', () => cp.spawn('node', ['child.cjs', '2', 'name']));
  await run('fork', () => cp.fork('child.cjs', ['2', 'fork'], { silent: true }));
  await run('exec', () => cp.exec(JSON.stringify(process.argv[0]) + ' child.cjs 2 exec'));
  await run('eval', () => cp.spawn(process.argv[0], ['-p', 'process.argv[0] === process.execPath']));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 5,
} satisfies ParityCase;
