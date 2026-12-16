import type { ParityCase } from '../../src/types.ts';

// No timer or IPC channel to keep the child alive. Each operation owns its next turn.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.cjs': `
        const z = require('node:zlib');
        const op = process.argv[2];
        const local = require('module').createRequire('/project/child.cjs');
        console.log(z === local('zlib'), z.Gzip.prototype instanceof require('stream').Transform);
        if (op === 'stream') {
          const s = z.createGzip();
          const chunks = [];
          s.on('data', chunk => chunks.push(chunk));
          s.on('end', () => console.log(z.unzipSync(Buffer.concat(chunks)).toString()));
          s.end('ok');
        } else if (op === 'error') {
          z.inflate('bad', e => console.log(e.code, e.errno, e.message));
        } else if (op === 'throw') {
          process.on('uncaughtException', e => console.log('caught', e.message));
          z.deflate('ok', () => { throw Error('child'); });
        } else if (op === 'exit') {
          z.gzip('ok', () => console.log('late'));
          process.exit(3);
        } else {
          z.Inflate.prototype._transform = (chunk, _, done) => done(null, chunk);
          Promise.resolve().then(() => z.gzip('ok', (err, b) => {
            if (err) throw err;
            z.unzip(b, (err, data) => console.log(err || data.toString()));
          }));
        }
      `,
    },
  },
  code: `
    const z = require('node:zlib');
    const { spawn } = require('child_process');
    (async () => {
      for (const op of ['stream', 'error', 'throw', 'exit', 'callback']) {
        const child = spawn('node', ['child.cjs', op]);
        let out = '', err = '';
        child.stdout.on('data', b => out += b);
        child.stderr.on('data', b => err += b);
        const code = await new Promise(r => child.on('close', r));
        console.log(op, code, out.trim(), err);
      }
      z.inflate(z.deflateSync('parent'), (err, data) => console.log(err || data.toString('hex')));
    })();
  `,
} satisfies ParityCase;
