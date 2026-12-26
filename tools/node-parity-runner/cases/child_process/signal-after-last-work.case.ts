import type { ParityCase } from '../../src/types.ts';

/**
 * A signal that comes while a program does its last work: nothing reads it, the loop is over, and
 * its listener does not run. With work left, or work the last turn starts, it runs after that turn:
 * after a timer `'beforeExit'` armed that is due when the loop goes on (`exit-due`: libuv runs due
 * timers before its first poll reads the signal), before one that is not (`exit-later`).
 * A 1 ms timer armed without the spin is due or not by the loop clock's ms: Node gives both orders.
 */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 7,
  cwd: '/project',
  setup: {
    files: {
      'project/busy.js': `
        const [how] = process.argv.slice(2);
        const until = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
        process.on('SIGTERM', () => { console.log('caught'); clearInterval(timer); });
        const timer = how === 'alive' && setInterval(() => {}, 1000);
        console.log('up');
        until(900);
        console.log('after');
        if (how === 'later') setTimeout(() => console.log('timer'), 50);
        if (how === 'exit-listener') process.on('beforeExit', () => console.log('beforeExit'));
        const start = { 'exit-immediate': setImmediate, 'exit-due': setTimeout, 'exit-later': (f) => setTimeout(f, 100) }[how];
        if (start) process.once('beforeExit', () => {
          console.log('beforeExit');
          start(() => console.log('task'));
          if (how === 'exit-due') until(10); // Its 1 ms has passed when the listener returns.
        });
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const run = (how) => new Promise((done) => {
      const child = spawn('node', ['busy.js', how], { cwd: process.cwd() });
      let out = '';
      child.stdout.on('data', (d) => { if (out === '') setTimeout(() => child.kill(), 200); out += d; });
      child.on('close', (...end) => done(console.log(how, out.trim().split('\\n').join(), ...end)));
    });
    (async () => { for (const how of ['idle', 'alive', 'later', 'exit-listener', 'exit-immediate', 'exit-due', 'exit-later']) await run(how); })();
  `,
};
export default c;
