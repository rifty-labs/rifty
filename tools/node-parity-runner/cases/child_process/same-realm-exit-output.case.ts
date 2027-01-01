/**
 * A child's output written before it ends reaches its parent whole, ahead of `'close'`, however it
 * ends: `process.exit()` in its first turn or a write's callback, a throw, a signal to itself; and
 * nothing written after; its writes in the order made. Chromium's same-realm child lost them (B44), also
 * after an `await` and in a promise job, and reordered them: `tests/browser-unit/same-realm-exit-output.spec.ts`
 * (here such an exit escapes the Node host: `backlog/runtime-js/same-realm-child-after-await`).
 */
import type { ParityCase } from '../../src/types.ts';

const SAY = "console.log('pre'); console.error('perr');";
const PROGRAMS: Record<string, string> = {
  sync: `${SAY} process.exit(0);`,
  'write-cb': "process.stdout.write('pre\\n', () => process.exit(0));",
  exit42: `${SAY} process.exit(42);`,
  'exit-listener': `process.on('exit', () => console.log('in-exit')); ${SAY} process.exit(0);`,
  'late-after-exit': `process.on('exit', () => setTimeout(() => console.log('late'), 0)); ${SAY} process.exit(0);`,
  throw: `${SAY} throw new Error('boom');`,
  'throw-in-tick': `${SAY} process.nextTick(() => { throw new Error('boom'); });`,
  'exit-in-handler': `process.on('uncaughtException', () => process.exit(7)); ${SAY} throw new Error('boom');`,
  'kill-self': `${SAY} process.kill(process.pid, 'SIGKILL');`,
  'write-sync':
    "require('node:fs').writeSync(1, 'pre\\n'); require('node:fs').writeSync(2, 'perr\\n'); process.exit(0);",
  '64KiB': "process.stdout.write('x'.repeat(65535) + 'y'); process.exit(0);",
  timeout0: `${SAY} setTimeout(() => process.exit(0), 0);`,
  'no-exit': SAY,
  'tick-order': "console.log('o1'); process.nextTick(() => console.log('tick'));",
  'ipc-output':
    "console.log('o1'); process.send('m1'); console.log('o2'); process.send('m2', () => { console.log('o3'); process.disconnect(); });",
  'next-tick': `${SAY} process.nextTick(() => process.exit(0));`,
};

const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: Object.fromEntries(
      Object.entries(PROGRAMS).map(([name, body]) => [`project/${name}.js`, body]),
    ),
  },
  code: `
    const cp = require('node:child_process');
    const names = ${JSON.stringify(Object.keys(PROGRAMS))};
    // Known lines of its output: an error report's own lines differ by path.
    const lines = (s) => s.split('\\n').filter((l) => /^(pre|perr|in-exit|late|Error: boom|o1|o2|o3|tick)$/.test(l)).join('|');
    const text = (s) => (s.length > 64 ? s.length + ':' + s.slice(-2) : lines(s));
    const run = (name, how) => new Promise((done) => {
      const f = name + '.js';
      if (how === 'execFile')
        return cp.execFile('node', [f], (e, out, err) => {
          console.log(how, name, e ? e.code : 0, e ? e.signal : null, text(out), lines(err));
          done();
        });
      const child = how === 'spawn' ? cp.spawn('node', [f]) : cp.fork('./' + f, [], { silent: true });
      let out = '';
      let err = '';
      const events = [];
      const messages = [];
      child.on('message', (m) => messages.push(m));
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.stdout.on('end', () => events.push('out-end'));
      child.stderr.on('end', () => events.push('err-end'));
      child.on('exit', () => events.push('exit'));
      child.on('close', (code, signal) => {
        // Node: each pipe ends and 'exit' comes ahead of 'close'; the order among them is the OS's.
        console.log(how, name, code, signal, text(out), lines(err), events.sort().join(','), messages.join());
        done();
      });
    });
    (async () => {
      for (const how of ['execFile', 'spawn', 'fork']) for (const name of names) await run(name, how);
    })();
  `,
};

export default c;
