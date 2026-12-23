/** `signal-timing` for children that run in their parent's realm. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  stdin: [],
  cwd: '/project',
  drainCapMs: 15_000,
  setup: {
    files: {
      'project/off.js': `
        const listener = () => process.stdout.write('ran;');
        process.on('SIGTERM', listener);
        process.kill(process.pid);
        process.off('SIGTERM', listener);
        setTimeout(() => process.exit(22), 200);
      `,
      'project/once.js': `
        process.once('SIGTERM', () => process.stdout.write('once;'));
        process.kill(process.pid);
        process.kill(process.pid);
        setTimeout(() => process.exit(22), 200);
      `,
      'project/fatal.js': `
        const { writeFileSync } = require('node:fs');
        if (process.argv[2] === 'listener') {
          process.once('SIGINT', () => {
            process.kill(process.pid, 'SIGINT');
            writeFileSync('after.txt', 'listener');
          });
        }
        setInterval(() => {}, 1000);
        process.kill(process.pid, 'SIGINT');
        if (process.argv[2] !== 'listener') writeFileSync('after.txt', 'main');
      `,
      'project/exiting.js': `
        process.on('SIGTERM', () => require('node:fs').writeFileSync('after.txt', 'exiting'));
        process.kill(process.pid);
        process.exit(3);
      `,
      'project/names.js': `
        const said = (...args) => process.stdout.write(args.join() + ';');
        const other = () => {};
        process.on('SIGIOT', said);
        process.on('SIGPOLL', other);
        process.on('SIGIO', (...args) => {
          said(...args);
          setTimeout(() => process.exit(22), 100);
        });
        process.off('SIGPOLL', other);
        said('ready');
        setInterval(() => {}, 1000);
      `,
      'project/live.js': `
        process.stdout.write('ready');
        setInterval(() => {}, 1000);
      `,
      'project/natural.js': `
        process.stdout.write('ready');
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const { existsSync } = require('node:fs');
    const probe = (send) => {
      try { return send(); } catch (error) { return error.code; }
    };
    const run = (file, mode, act) => new Promise((resolve) => {
      const child = spawn('node', [file, mode]);
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
        act?.(child, out);
      });
      child.on('close', (code, signal) => resolve([file, mode, out, code, signal].join()));
    });
    (async () => {
      const events = [];
      for (const [file, mode] of [
        ['off.js'], ['once.js'], ['fatal.js', 'main'], ['fatal.js', 'listener'], ['exiting.js'],
      ]) console.log(await run(file, String(mode)), 'wrote after', existsSync('after.txt'));

      // Two names of one signal; what a program ignores by default.
      console.log(await run('names.js', 'x', (child, out) => {
        // One at a time: Node may run two pending signals in either order.
        const signals = out.includes('SIGIOT') ? ['SIGIO'] :
          out.includes('ready') ? ['SIGURG', 'SIGPIPE', 'SIGXFSZ', 'SIGABRT'] : [];
        if (events.includes(signals[0])) return;
        for (const signal of signals) events.push(signal, child.kill(signal));
      }), events.splice(0).join());

      // Reaped by its 'exit' event; the event comes after the sender's own code.
      const watch = (child, label) => child.on('exit', () => events.push(label,
        probe(() => process.kill(child.pid, 0)), probe(() => process.kill(child.pid)), child.kill(0)));
      console.log(await run('live.js', 'x', (child) => {
        events.push('sent', process.kill(child.pid));
        watch(child, 'exit');
      }));
      await run('natural.js', 'x', (child) => watch(child, 'natural'));
      console.log(events.join());
    })();
  `,
};

export default c;
