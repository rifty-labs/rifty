/**
 * A same-realm child hears `'beforeExit'` as Node's: once per drained loop, again after work a
 * listener started or after a handled throw of one, never after `exit()` or a fatal error, with its
 * `exitCode`; then `'exit'`.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  code: `
    const cp = require('node:child_process');
    const fs = require('node:fs');
    const names = ['empty', 'again', 'microtask', 'explicit', 'explicit-in', 'uncaught', 'handled', 'code', 'throws', 'rethrown', 'async', 'jobs', 'jobs-timer', 'jobs-immediate', 'jobs-cancel', 'unheard', 'report'];
    const run = (name, how) => new Promise((resolve) => {
      fs.rmSync(name + '.json', { force: true });
      const child = how === 'fork'
        ? cp.fork('./child.js', [name], { silent: true })
        : cp.spawn('node', ['child.js', name]);
      let out = '';
      let err = '';
      const events = [];
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('exit', (code, signal) => events.push('exit ' + code + ' ' + signal));
      child.on('close', (code, signal) => {
        events.push('close ' + code + ' ' + signal);
        const error = (err.match(/^Error: .*$/m) || ['-'])[0];
        console.log(how, JSON.stringify(out), error, events.join(', '), 'report', fs.existsSync(name + '.json'));
        resolve();
      });
    });
    (async () => { for (const how of ['fork', 'spawn']) for (const name of names) await run(name, how); })();
  `,
  setup: {
    files: {
      'project/child.js': `
        const fs = require('node:fs');
        const name = process.argv[2];
        const log = (...a) => console.log(name, ...a);
        process.on('exit', (c) => log('exit', c, process.exitCode));
        if (name === 'empty') process.on('beforeExit', (c) => log('beforeExit', c));
        if (name === 'again') {
          let n = 0;
          process.on('beforeExit', (c) => {
            log('beforeExit', c, ++n);
            if (n < 3) setTimeout(() => log('timer', n), 1);
          });
        }
        if (name === 'microtask') {
          process.on('beforeExit', (c) => {
            log('beforeExit', c);
            Promise.resolve().then(() => log('then'));
            process.nextTick(() => log('tick'));
          });
        }
        if (name === 'explicit') {
          process.on('beforeExit', (c) => log('beforeExit', c));
          setTimeout(() => process.exit(3), 1);
        }
        if (name === 'explicit-in') {
          process.on('beforeExit', (c) => { log('beforeExit', c); process.exit(4); });
        }
        if (name === 'uncaught') {
          process.on('beforeExit', (c) => log('beforeExit', c));
          setTimeout(() => { throw new Error('boom'); }, 1);
        }
        if (name === 'handled') {
          process.on('beforeExit', (c) => log('beforeExit', c));
          process.on('uncaughtException', (e) => log('caught', e.message));
          setTimeout(() => { throw new Error('boom'); }, 1);
        }
        if (name === 'code') {
          let n = 0;
          process.on('beforeExit', (c) => {
            log('beforeExit', c, process.exitCode);
            if (++n === 1) { process.exitCode = 5; setImmediate(() => log('immediate')); }
          });
        }
        if (name === 'throws') {
          process.on('beforeExit', (c) => { log('beforeExit', c); throw new Error('in listener'); });
        }
        if (name === 'rethrown') {
          let n = 0;
          process.on('uncaughtException', (e) => { log('caught', e.message, n); if (n === 2) process.exitCode = 2; });
          process.on('beforeExit', (c) => { log('beforeExit', c, ++n); if (n < 3) throw new Error('again'); });
        }
        if (name === 'async') {
          let n = 0;
          process.on('beforeExit', async (c) => {
            log('beforeExit', c, ++n);
            if (n === 1) await new Promise((r) => setTimeout(r, 5));
            log('flushed', n);
          });
        }
        if (name === 'jobs' || name === 'jobs-timer') {
          process.once('beforeExit', async (c) => {
            log('beforeExit', c);
            for (let i = 0; i < 100; i++) await null;
            if (name === 'jobs-timer') await new Promise((r) => setTimeout(r, 1));
            process.exitCode = 7;
            log('flushed');
          });
        }
        if (name === 'jobs-immediate' || name === 'jobs-cancel') {
          let n = 0;
          const jobs = async () => {
            const guard = name === 'jobs-cancel' && setTimeout(() => log('guard'), 50);
            for (let i = 0; i < 100; i++) await null;
            if (guard) clearTimeout(guard);
            else setImmediate(() => log('immediate'));
          };
          process.on('beforeExit', (c) => {
            log('beforeExit', c, ++n);
            if (n > 2) process.exit(9); // a round Node does not have
            if (n === 1 || name === 'jobs-cancel') jobs();
          });
        }
        if (name === 'unheard') {
          const late = () => { log('late'); process.exitCode = 9; };
          setTimeout(() => setTimeout(late, 1).unref(), 1).unref();
        }
        if (name === 'report') {
          process.once('beforeExit', async () => {
            await new Promise((r) => setTimeout(r, 5));
            fs.writeFileSync('report.json', 'final');
            process.exitCode = 6;
            log('flushed');
          });
        }
        log('body');
      `,
    },
  },
};

export default c;
