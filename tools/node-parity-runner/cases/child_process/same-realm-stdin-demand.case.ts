import type { ParityCase } from '../../src/types.ts';

// IPC gates the fork’s read until the parent has reused the written buffers.
const child = `
  const { Buffer: B } = require('node:buffer');
  const input = process.stdin;
  const parts = [];
  const out = (s) => process.stdout.write(s + '\\n');
  const read = () => {
    const removed = () => out('removed');
    input.on('newListener', (event) => {
      if (event === 'data' && parts.length) out('too early');
    });
    input.once('data', removed);
    input.off('data', removed);
    input.addListener('data', (b) => {
      if (require('node:process') !== process) out('wrong process');
      if (!B.isBuffer(b)) out('not a Buffer');
      parts.push(b);
    });
    input.prependOnceListener('data', () => out('first ' + parts.length));
    input.once('end', () => {
      const bytes = B.concat(parts);
      out('end ' + bytes.length + ' ' + bytes.subarray(0, 8).toString('hex'));
      if (process.send) process.disconnect();
    });
  };
  if (process.argv[2]?.startsWith('live')) {
    read();
    process.stderr.write('ready');
  } else if (process.send) {
    input.on('end', () => { if (!parts.length) out('premature EOF'); });
    process.once('message', read);
    process.send('ready');
  } else {
    return new Promise(resolve => setImmediate(() => {
      read();
      input.once('end', resolve);
    }));
  }
`;

export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: { files: { 'project/read.cjs': child } },
  code: `
    const { Buffer: B } = require('node:buffer');
    const { fork, spawn } = require('node:child_process');
    const parent = require('node:process');
    const run = (kind) => new Promise((resolve) => {
      const ipc = kind === 'fork';
      const c = ipc ? fork('read.cjs', [], { silent: true }) : spawn('node', ['read.cjs', kind]);
      let body = '', errors = '', callbacks = '';
      c.stdout.on('data', (b) => { body += b; });
      c.stderr.on('data', (b) => {
        errors += b;
        if (kind.startsWith('live') && errors === 'ready') send();
      });
      c.on('close', (code, signal) => {
        resolve([kind, code, signal, callbacks, body, errors, require('process') === parent]);
      });
      const send = () => {
        c.stdin.write(B.alloc(0));
        if (kind.endsWith('empty')) return c.stdin.end();
        const a = B.from([ipc ? 42 : 0, 255, 128]);
        const b = new Uint8Array([10, 195, 169]);
        c.stdin.write(a, (e) => { a.fill(1); callbacks += e ? e.message : 'a'; });
        c.stdin.write(b, (e) => { b.fill(2); callbacks += e ? e.message : 'b'; });
        const view = new Uint8Array([77, 33, 63, 88]);
        c.stdin.end(new DataView(view.buffer, 1, 2), (e) => {
          view.fill(3);
          callbacks += e ? e.message : 'end';
          if (ipc) c.send('read');
        });
      };
      if (ipc) c.once('message', send);
      else if (!kind.startsWith('live')) send();
    });
    Promise.all(['spawn', 'fork', 'empty', 'live', 'live-empty'].map(run)).then(rows => console.log(JSON.stringify(rows)));
  `,
  expected: JSON.stringify([
    ['spawn', 0, null, 'abend', 'first 0\nend 8 00ff800ac3a9213f\n', '', true],
    ['fork', 0, null, 'abend', 'first 0\nend 8 2aff800ac3a9213f\n', '', true],
    ['empty', 0, null, '', 'end 0 \n', '', true],
    ['live', 0, null, 'abend', 'first 0\nend 8 00ff800ac3a9213f\n', 'ready', true],
    ['live-empty', 0, null, '', 'end 0 \n', 'ready', true],
  ]),
} satisfies ParityCase;
