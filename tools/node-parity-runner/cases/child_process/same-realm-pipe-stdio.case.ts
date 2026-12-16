import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'http',
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/pipe.cjs': `
        const [port, kind, name] = process.argv.slice(2);
        const dest = process[name];
        const hold = setTimeout(() => process.exit(2), 3000);
        dest.on('error', () => process.exit(3));
        function send(src) {
          setImmediate(() => {
            src.pipe(dest);
            src.on('end', () => dest.write('TAIL', err => {
              if (err) process.exit(4);
              clearTimeout(hold);
            }));
            if (kind === 'gzip') src.end('body');
          });
        }
        if (kind === 'gzip') send(require('zlib').createGzip());
        else require('http').get({ host: '127.0.0.1', port: +port }, send);
      `,
    },
  },
  code: `
    const http = require('node:http');
    const { spawn } = require('node:child_process');
    const server = http.createServer((req, res) => res.end('body'));
    server.listen(0, '127.0.0.1', async () => {
      for (const kind of ['http', 'gzip']) for (const name of ['stdout', 'stderr']) {
        const child = spawn('node', ['pipe.cjs', String(server.address().port), kind, name]);
        const chunks = [];
        child[name].on('data', bytes => chunks.push(bytes));
        const code = await new Promise(resolve => child.on('close', resolve));
        const out = require('node:buffer').Buffer.concat(chunks);
        console.log(kind, name, code, out.subarray(kind === 'gzip' ? -4 : 0).toString());
      }
      server.close();
    });
  `,
} satisfies ParityCase;
