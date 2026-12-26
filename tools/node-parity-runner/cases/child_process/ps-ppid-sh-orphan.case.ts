/**
 * How `tree-kill` ends a tree: `ps -o pid --no-headers --ppid <pid>` names a process's children, no
 * child is status 1; a signal to `sh` ends `sh` alone, its child's listener runs to the end, and
 * the pipe closes after it. With no listener a child and its `sh`, killed in one turn, both die of it.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  drainCapMs: 20_000,
  cwd: '/project',
  setup: {
    files: {
      'project/server.js': `
        process.on('SIGTERM', () => {
          console.log('closing');
          setTimeout(() => { console.log('closed'); process.exit(3); }, 200);
        });
        setInterval(() => {}, 1000);
        console.log('ready');
      `,
      'project/plain.js': `setInterval(() => {}, 1000); console.log('ready');`,
      'project/main.js': `
        const { spawn } = require('node:child_process');
        const run = (args) => new Promise((done) => {
          const ps = spawn('ps', args);
          let out = '';
          ps.stdout.on('data', (d) => { out += d; });
          ps.on('close', (code) => done({ code, rows: out.split('\\n').map((row) => row.trim().split(/ +/)) }));
        });
        const sh = spawn('/bin/sh', ['-c', 'node server.js; echo after']);
        const log = [];
        sh.on('exit', (code, signal) => log.push('exit ' + code + ' ' + signal));
        sh.on('close', (code, signal) => {
          log.push('close ' + code + ' ' + signal);
          console.log(log.join(' | '));
          const plain = spawn('/bin/sh', ['-c', 'node plain.js']);
          plain.stdout.once('data', async () => {
            const { code, rows } = await run(['-o', 'pid', '--no-headers', '--ppid', plain.pid]);
            // dash may have become node: it has no child then.
            if (code === 0) process.kill(Number(rows[0][0]));
            process.kill(plain.pid);
          });
          plain.on('close', (...end) => console.log('plain', ...end));
        });
        sh.stdout.on('data', async (d) => {
          log.push(String(d).trim());
          if (!String(d).includes('ready')) return;
          const children = await run(['-o', 'pid', '--no-headers', '--ppid', sh.pid]);
          const pid = Number(children.rows[0][0]);
          console.log('children', children.code, children.rows.length, children.rows[0].length, pid > sh.pid);
          console.log('none', JSON.stringify(await run(['-o', 'pid', '--no-headers', '--ppid', pid])));
          const both = await run(['--ppid', sh.pid, '-o', 'ppid,pid']);
          console.log('header', both.rows[0], both.rows[1][0] === String(sh.pid), both.rows[1][1] === String(pid));
          console.log('none, header', JSON.stringify(await run(['--ppid', pid, '-o', 'pid'])));
          console.log('kill sh', process.kill(sh.pid));
          sh.once('exit', () => {
            console.log('server lives', process.kill(pid, 0));
            process.kill(pid);
          });
        });
      `,
    },
  },
  code: `
    require('node:child_process').spawn('node', ['main.js'], {
      cwd: process.cwd(),
      stdio: ['ignore', 'inherit', 'inherit'],
    });
  `,
  expected: /exit null SIGTERM \| closing \| closed \| close null SIGTERM/,
};

export default c;
