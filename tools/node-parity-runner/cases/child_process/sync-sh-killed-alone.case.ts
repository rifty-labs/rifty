import { syncChildCase } from '../../src/sync-child-case.ts';

/** A blocked caller's `sh`, ended by the call: the call returns, the program under `sh` lives on. */
export default syncChildCase(
  `
const cp = require('node:child_process');
const alive = (pid) => { try { return process.kill(pid, 0); } catch (e) { return e.code; } };
const line = 'node leaf.cjs; echo after';
const row = (name, options) => {
  const start = Date.now();
  const { error, status, signal, stdout } = cp.spawnSync(line, { shell: true, encoding: 'utf8', ...options });
  const pid = Number(/^\\d+/.exec(stdout)?.[0]);
  const lives = alive(pid);
  if (lives === true) process.kill(pid, 'SIGKILL');
  console.log(name, error?.code, status, signal, stdout.includes('after'), 'lives', lives, Date.now() - start < 7000);
};
row('timeout', { timeout: 1500 });
row('timeout-kill', { timeout: 1500, killSignal: 'SIGKILL' });
row('overflow', { maxBuffer: 20 });
`,
  {
    setup: {
      files: {
        'leaf.cjs': `console.log(process.pid + ' '.repeat(40)); setTimeout(() => {}, 9000);`,
      },
    },
    expectedPhysicalWorkers: 4,
  },
);
