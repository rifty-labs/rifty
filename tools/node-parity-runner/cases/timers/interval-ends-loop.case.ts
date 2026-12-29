import type { ParityCase } from '../../src/types.ts';

/**
 * What an interval's own callback does to the loop it holds: cleared there it is the last hold, and
 * `'beforeExit'` comes after that turn's jobs and what the turn started; unref'd there it holds no
 * more; an `exit()` there runs nothing after.
 */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 4,
  cwd: '/project',
  setup: {
    files: {
      'project/interval.js': `
        const [how] = process.argv.slice(2);
        let left = 2;
        process.on('beforeExit', () => {
          console.log('beforeExit', left);
          if (how !== 'clear' || left-- === 0) return;
          run(); // The loop goes on: the event is due again after it.
        });
        process.on('exit', (code) => console.log('exit', code));
        const run = () => {
          let n = 0;
          const timer = setInterval(() => {
            console.log('tick', ++n);
            Promise.resolve().then(() => console.log('job', n));
            process.nextTick(() => console.log('next', n));
            if (n < 2) return;
            if (how === 'exit') {
              setImmediate(() => console.log('never'));
              process.exit(3);
            }
            if (how === 'unref' && n === 2) timer.unref();
            if (how === 'clear' || how === 'clear-start') {
              clearInterval(timer);
              console.log('cleared', timer.hasRef(), timer._destroyed);
            }
            if (how === 'clear-start') setImmediate(() => console.log('immediate'));
          }, how === 'unref' ? 100 : 2);
        };
        run();
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const cwd = require('node:process').cwd();
    const run = (how) => new Promise((done) => {
      const child = spawn('node', ['interval.js', how], { cwd });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.on('close', (code) => done(how + ' ' + code + '\\n' + out));
    });
    Promise.all(['clear', 'clear-start', 'unref', 'exit'].map(run)).then((all) => all.forEach((one) => console.log(one)));
  `,
};

export default c;
