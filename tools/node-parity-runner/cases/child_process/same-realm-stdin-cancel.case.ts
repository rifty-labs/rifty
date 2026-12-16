import type { ParityCase } from '../../src/types.ts';

// Linux Node 24.16.0, fresh default child_process pipe. A single write
// admits 146176 bytes before the peer reads. Destruction cancels the tail.
export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/read.cjs': `
      setImmediate(() => {
        let bytes = 0;
        process.stdin.on('data', b => bytes += b.length);
        process.stdin.on('end', () => process.stdout.write(String(bytes)));
      });
    `,
    },
  },
  code: `
    const {spawn} = require('node:child_process');
    const {setDefaultHighWaterMark} = require('node:stream');
    const run = (size, fail) => new Promise(resolve => {
      const c = spawn('node',['read.cjs']);
      const p = c.stdin;
      const done = [];
      let body = '';
      c.stdout.on('data', b => body += b);
      const record = key => err => done.push(key + '=' + (err?.code || err?.message || 'ok'));
      p.on('error', record('error'));
      p.once('close',record('close'));
      const admitted = p.write(Buffer.alloc(size), record('write'));
      if (size > 146176) {
        p.write('queued',record('queued'));
        p.end(record('end'));
      }
      p.destroy(fail ? Error('stop') : undefined);
      c.on('close', code => setImmediate(() => {
        console.log(size, fail, admitted, code, body, done.join(','));
        resolve();
      }));
    });
    (async () => {
      setDefaultHighWaterMark(false,17503);
      await run(65537, false);
      await run(146176, false);
      await run(146177, false);
      await run(4194304, true);
    })();
  `,
} satisfies ParityCase;
