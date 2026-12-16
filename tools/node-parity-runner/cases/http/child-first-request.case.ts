import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'http',
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/child.cjs': `
        const hold = setTimeout(() => process.exit(1), 3000);
        require('node:http').get({ host: '127.0.0.1', port: +process.argv[2] }, res => {
          res.on('data', b => process.stdout.write(b));
          res.on('end', () => clearTimeout(hold));
        });
      `,
    },
  },
  code: `
    const http = require('node:http');
    const server = http.createServer((req, res) => res.end('ok'));
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const child = require('node:child_process').spawn('node', ['child.cjs', String(port)]);
      let out = '';
      child.stdout.on('data', b => out += b);
      child.on('close', code => {
        console.log('child', code, out, require('node:process') === process);
        http.get({ host: '127.0.0.1', port }, res => {
          let body = '';
          res.on('data', b => body += b);
          res.on('end', () => { console.log('parent', body); server.close(); });
        });
      });
    });
  `,
} satisfies ParityCase;
