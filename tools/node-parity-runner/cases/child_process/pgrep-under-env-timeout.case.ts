import type { ParityCase } from '../../src/types.ts';

/** `pgrep` leaves itself out, not the `timeout` it runs under; `env` has become it. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  cwd: '/project',
  setup: {
    files: {
      'project/main.js': `
const { spawn } = require('node:child_process');
const run = (file, args) => new Promise((done) => {
  let out = '';
  const child = spawn(file, args);
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (...end) => { console.log(file, args.join(' '), end.join(), out.replace(/^\\d+ /gm, 'PID ').trim()); done(); });
});
(async () => {
  await run('pgrep', ['-af', 'mark-one']);
  await run('env', ['pgrep', '-af', 'mark-two']);
  await run('timeout', ['5', 'pgrep', '-af', 'mark-three']);
  await run('timeout', ['5', 'env', 'pgrep', '-af', 'mark-four']);
})();`,
    },
  },
  code: "require('node:child_process').spawn('node', ['main.js'], { cwd: process.cwd(), stdio: ['ignore', 'inherit', 'inherit'] });",
} satisfies ParityCase;
