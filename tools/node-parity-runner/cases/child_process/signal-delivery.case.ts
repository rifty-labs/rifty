/**
 * Signals between live processes by pid: a listener runs and the process lives on, no listener is
 * the default action, a gone pid is ESRCH. `child.kill()` and `process.kill()` are one path.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 12,
  cwd: '/project',
  setup: {
    files: {
      'project/handler.js': `
        for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGWINCH'])
          process.on(name, (...args) => {
            process.stdout.write(args.join() + ';');
            if (name === 'SIGTERM') process.exit(7);
          });
        process.send('ready');
        setInterval(() => {}, 1000);
      `,
      'project/resend.js': `
        process.once('SIGINT', () => {
          process.stdout.write('cleanup;');
          process.kill(process.pid, 'SIGINT');
          process.stdout.write('after;');
        });
        process.send('ready');
        setInterval(() => {}, 1000);
      `,
      'project/plain.js': `
        process.send('ready');
        setInterval(() => {}, 1000);
      `,
      'project/busy.js': `
        process.send('ready');
        for (;;);
      `,
      'project/removed.js': `
        const listener = () => process.stdout.write('ran;');
        process.on('SIGTERM', listener).off('SIGTERM', listener);
        process.send('ready');
        setInterval(() => {}, 1000);
      `,
      'project/self.js': `
        process.on('SIGUSR2', (...args) => {
          process.stdout.write(args.join() + ';');
          process.kill(process.pid);
          process.stdout.write('after;');
        });
        process.stdout.write(process.kill(process.pid, 'SIGWINCH') + ';');
        process.stdout.write(process.kill(process.pid, 'SIGUSR2') + ';');
        setInterval(() => {}, 1000);
      `,
      'project/sender.js': `
        const target = Number(process.argv[2]);
        const said = [process.kill(target, 0), process.kill(process.ppid, 0), process.kill(target, 'SIGTERM')];
        process.stdout.write(said.join() + ';');
      `,
      'project/parent.js': `
        const { fork } = require('node:child_process');
        const child = fork('handler.js', [], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
        child.stdout.pipe(process.stdout);
        child.once('message', () => process.send(child.pid));
        child.once('close', (code, signal) => {
          process.stdout.write('grandchild ' + code + '/' + signal + ';', () => process.exit(0));
        });
      `,
    },
  },
  code: `
    const { fork, spawn } = require('node:child_process');
    const cwd = require('node:process').cwd();
    const start = (file, args = []) => {
      const child = fork(file, args, { cwd, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
      child.out = '';
      child.stdout.on('data', (chunk) => { child.out += chunk; });
      child.stderr.on('data', (chunk) => { child.out += 'ERR ' + chunk; });
      child.ready = new Promise((resolve) => child.once('message', resolve));
      child.end = new Promise((resolve) => child.once('close', (code, signal) => resolve(code + '/' + signal)));
      return child;
    };
    const probe = (pid) => {
      try { return process.kill(pid, 0); } catch (error) { return error.code; }
    };
    const until = async (child, text) => {
      while (!child.out.includes(text)) await new Promise((resolve) => setTimeout(resolve, 5));
    };
    (async () => {
      for (const send of ['process.kill', 'child.kill']) {
        const child = start('handler.js');
        const kill = (signal) => send === 'child.kill' ? child.kill(signal) : process.kill(child.pid, signal);
        await child.ready;
        const said = [probe(child.pid)];
        for (const [signal, text] of [['SIGINT', 'SIGINT,2'], [1, 'SIGHUP,1'], ['SIGWINCH', 'SIGWINCH,28']]) {
          said.push(kill(signal));
          await until(child, text);
        }
        said.push(kill(), await child.end, probe(child.pid));
        console.log(send, said.join(), child.out);
      }
      for (const [file, signal] of [
        ['resend.js', 'SIGINT'], ['plain.js', 'SIGHUP'], ['plain.js', 'SIGKILL'],
        ['busy.js', 'SIGTERM'], ['removed.js', 'SIGTERM'], ['handler.js', 'SIGKILL'],
      ]) {
        const child = start(file);
        await child.ready;
        const ignored = [process.kill(child.pid, 'SIGCHLD'), process.kill(child.pid, 'SIGCONT')];
        console.log(file, signal, ignored.join(), process.kill(child.pid, signal), await child.end, child.out);
      }
      const self = start('self.js');
      console.log('self', await self.end, self.out);

      const sibling = start('handler.js');
      await sibling.ready;
      const sender = start('sender.js', [String(sibling.pid)]);
      console.log('sibling', await sender.end, sender.out, await sibling.end, sibling.out);

      const parent = start('parent.js');
      const grandchild = await parent.ready;
      console.log('grandchild', process.kill(grandchild, 'SIGTERM'), await parent.end, parent.out);
    })();
  `,
};

export default c;
