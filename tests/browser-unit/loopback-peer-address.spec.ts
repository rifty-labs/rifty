import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// Who a server of the project sees, and whom its client, in Chromium: as Node 24.16.0 (parity
// `http/loopback-peer-address`). IPv4 to a server without a host: compat `http.md`.
const FILES = {
  'main.cjs': `const http = require('node:http');
const { execFile } = require('node:child_process');
const seen = (s) => [s.remoteAddress, s.remoteFamily, s.localAddress].join(' ');
const listen = (...at) => new Promise((ok) => { const s = http.createServer((req, res) => res.end('server ' + seen(req.socket))).listen(...at, () => ok(s)); });
const get = (port, options) => new Promise((ok) => {
  http.get({ port, agent: false, ...options }, (res) => {
    let body = '';
    const client = [res.socket.remoteAddress, res.socket.remoteFamily].join(' ');
    res.on('data', (d) => (body += d));
    res.on('end', () => ok(body + ' | client ' + client));
  }).on('error', (e) => ok('error ' + e.code));
});
(async () => {
  const dual = await listen(0);
  const four = await listen(0, '127.0.0.1');
  const { port } = dual.address();
  console.log('family 6', await get(port, { host: 'localhost', family: 6 }));
  const agent = new http.Agent({ family: 6 });
  console.log("the agent's family 6", await get(port, { host: 'localhost', agent }));
  console.log('::1', await get(port, { host: '::1' }));
  console.log('fetch [::1]', await fetch('http://[::1]:' + port + '/').then((r) => r.text()));
  const v4 = four.address().port;
  console.log('family 4', await get(v4, { host: 'localhost', family: 4 }));
  console.log('fetch 127.0.0.1', await fetch('http://127.0.0.1:' + v4 + '/').then((r) => r.text()));
  const out = await new Promise((ok) => execFile(process.execPath, ['child.cjs', String(port)], (err, stdout) => ok(stdout)));
  console.log('child family 6', out);
  dual.close(); four.close();
})();
`,
  'child.cjs': `const http = require('node:http');
http.get({ host: 'localhost', port: Number(process.argv[2]), family: 6, agent: false }, (res) => {
  let body = '';
  res.on('data', (d) => (body += d));
  res.on('end', () => process.stdout.write(body + ' | client ' + res.socket.remoteAddress + ' ' + res.socket.remoteFamily));
}).on('error', (e) => process.stdout.write('error ' + e.code));
`,
};
const NODE = `family 6 server ::1 IPv6 ::1 | client ::1 IPv6
the agent's family 6 server ::1 IPv6 ::1 | client ::1 IPv6
::1 server ::1 IPv6 ::1 | client ::1 IPv6
fetch [::1] server ::1 IPv6 ::1
family 4 server 127.0.0.1 IPv4 127.0.0.1 | client 127.0.0.1 IPv4
fetch 127.0.0.1 server 127.0.0.1 IPv4 127.0.0.1
child family 6 server ::1 IPv6 ::1 | client ::1 IPv6
`;

test('a request by IPv6 is ::1 at both ends, by IPv4 127.0.0.1, from another process too', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'loopback-peer-address',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(FILES))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const run = await execLine(page, 'node main.cjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(NODE);
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
