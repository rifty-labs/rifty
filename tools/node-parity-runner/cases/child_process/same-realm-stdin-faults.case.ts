import type { ParityCase } from '../../src/types.ts';

export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/consumer.cjs': `
        const kind = process.argv[2];
        const input = process.stdin;
        let n = 0;
        const data = b => {
          n += b.length;
          if (kind === 'throw') throw Error('stdin-fault');
          if (kind === 'exit') process.exit(8);
        };
        if (kind === 'kill') {
          process.stdout.write('ready');
          return new Promise(() => setInterval(() => {}, 1000));
        }
        if (kind !== 'unread') {
          input.on('end', () => process.stdout.write('read:' + n));
          if (kind === 'prepend') input.prependListener('data', data);
          else if (kind !== 'end-only') setImmediate(() => {
            input.on('data', data);
            if (kind === 'remove') input.off('data', data);
          });
        }
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const { Buffer: B } = require('node:buffer');
    const parent = require('node:process');
    const run = kind => new Promise(resolve => {
      const c = spawn('node', ['consumer.cjs', kind]);
      let body = '', err = '';
      const events = [];
      c.stdout.on('data', d => {
        body += d;
        if (kind === 'kill' && body === 'ready') c.kill();
      });
      c.stderr.on('data', d => { err += d; });
      c.stdin.on('error', e => events.push('error:' + e.code));
      const size = ['large', 'unread', 'kill'].includes(kind) ? 4 * 1024 * 1024 : 10;
      const ok = c.stdin.write(B.alloc(size, 42), e => events.push('write:' + (e?.code || 'ok')));
      c.stdin.end(e => events.push('end:' + (e?.code || 'ok')));
      c.on('close', (code, signal) => setImmediate(() => {
        console.log(kind, ok, code, signal, events.join(','), body || '-', err.includes('stdin-fault'),
          require('process') === parent && parent === process);
        resolve();
      }));
    });
    (async () => {
      for (const kind of ['large', 'unread', 'kill', 'end-only', 'prepend', 'throw', 'exit', 'remove'])
        await run(kind);
    })();
  `,
  expected: [
    'large false 0 null write:ok,end:ok read:4194304 false true',
    'unread false 0 null write:EPIPE,end:EPIPE,error:EPIPE - false true',
    'kill false null SIGTERM write:EPIPE,end:EPIPE,error:EPIPE ready false true',
    'end-only true 0 null write:ok,end:ok - false true',
    'prepend true 0 null write:ok,end:ok - false true',
    'throw true 1 null write:ok,end:ok - true true',
    'exit true 8 null write:ok,end:ok - false true',
    'remove true 0 null write:ok,end:ok read:0 false true',
  ].join('\n'),
} satisfies ParityCase;
