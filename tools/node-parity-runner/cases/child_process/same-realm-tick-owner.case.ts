import type { ParityCase } from '../../src/types.ts';

/** A parent's tick error is the parent's while a child of the same realm runs, ends, or calls back into it. */
export default {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/watched.txt': 'old',
      'project/child.js': `
const fs = require('node:fs');
const atExit = (run) => { process.on('exit', run); setTimeout(() => process.exit(7), 20); };
const modes = {
  quiet() {},
  busy() {
    let left = 12;
    const timer = setInterval(() => process.nextTick(() => { if (--left === 0) clearInterval(timer); }), 1);
  },
  throws() { process.nextTick(() => { throw new Error('the child'); }); },
  print() { console.log('p'); },
  send() { process.send('hi'); },
  stdin() { process.stdin.resume(); },
  printAtExit() { atExit(() => process.stdout.write('last')); },
  sendAtExit() { atExit(() => process.send('hi')); },
  disconnectAtExit() { atExit(() => process.disconnect()); },
  writeAtExit() { atExit(() => fs.writeFileSync('watched.txt', 'new')); },
};
modes[process.argv[2]]();
`,
      'project/fatal.js': `
require('node:child_process').fork('child.js', ['busy'], { silent: true });
setTimeout(() => process.nextTick(() => { throw new Error('nobody listens'); }), 3);
`,
    },
  },
  code: `
const { fork } = require('node:child_process');
const fs = require('node:fs');
let heard = [];
let arrived;
process.on('uncaughtException', (error) => { heard.push(error.message); arrived(); });
const fail = () => process.nextTick(() => { throw new Error('t'); });
const { nextTick } = process;
const kid = (mode) => { const child = fork('child.js', [mode], { silent: true }); child.stdout.resume(); return child; };
const on = (child, event) => child.on(event, fail);
const rows = {
  beforeFork() { fail(); return kid('quiet'); },
  afterFork() { const child = kid('quiet'); fail(); return child; },
  bothThrow() { const child = kid('throws'); fail(); return child; },
  spawnEvent: () => on(kid('quiet'), 'spawn'),
  message: () => on(kid('send'), 'message'),
  exitEvent: () => on(kid('quiet'), 'exit'),
  closeEvent: () => on(kid('quiet'), 'close'),
  data() { const child = kid('print'); on(child.stdout, 'data'); return child; },
  writeCallback() { const child = kid('stdin'); child.stdin.end('x', fail); return child; },
  timerWhileBusy() { const child = kid('busy'); setTimeout(fail, 3); return child; },
  awaitWhileBusy() { const child = kid('busy'); (async () => { await null; await new Promise(setImmediate); fail(); })(); return child; },
  unboundWhileBusy() { const child = kid('busy'); setTimeout(() => nextTick(() => { throw new Error('t'); }), 3); return child; },
  dataAtExit() { const child = kid('printAtExit'); on(child.stdout, 'data'); return child; },
  messageAtExit: () => on(kid('sendAtExit'), 'message'),
  disconnectAtExit: () => on(kid('disconnectAtExit'), 'disconnect'),
  watchAtExit() { const watcher = fs.watch('watched.txt', () => { watcher.close(); fail(); }); return kid('writeAtExit'); },
};
(async () => {
  for (const [name, start] of Object.entries(rows)) {
    heard = [];
    const tick = new Promise((resolve) => { arrived = resolve; });
    const code = await new Promise((resolve) => start().on('close', resolve));
    await tick;
    console.log(name, code, heard.join());
  }
  fork('fatal.js', [], { silent: true }).on('close', (code) => console.log('fatal', code, heard.join()));
})();
`,
} satisfies ParityCase;
