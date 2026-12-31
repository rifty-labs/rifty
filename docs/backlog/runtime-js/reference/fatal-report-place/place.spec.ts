// Copy to tests/browser-unit/zz-place.spec.ts, then:
// RIFTY_PLAYGROUND_PORT=5299 npx playwright test --config playwright.browser-unit.config.ts zz-place
// Before #2189: copy the imported websocket-outside-listener-programs.ts too.
// Prints, per program, the fatal report's head: Node, then `node <file>` in the COI Workbench.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { upgradeServer } from '../../tools/node-parity-runner/cases/http/websocket-outside-listener-programs.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { runNodeOracle, runOwnerCommand } from './fixtures/message-port-ref-cases.ts';

// What runs `act()`: a 'data' listener of a socket to a server outside, one of a socket of the project, a timer.
const sources = (host: string, port: number): Record<string, string> => ({
  upgrade: `const key = 'dGhlIHNhbXBsZSBub25jZQ==';
const headers = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key };
const req = require('node:http').request({ host: '${host}', port: ${port}, path: '/', headers });
req.on('upgrade', (res, socket) => { socket.on('data', act); socket.write(Buffer.from([0x81, 0x81, 0, 0, 0, 0, 97])); });
req.end();`,
  net: `const net = require('node:net');
const s = net.createServer((c) => c.write('x')).listen(0, () => net.connect(s.address().port).on('data', act));`,
  timer: 'setTimeout(act, 1);',
});
const acts: Record<string, string> = {
  'control: throw new Error': `function act() {
  throw new Error('m');
}`,
  '1 throw in uncaughtException': `process.on('uncaughtException', () => {
  throw new Error('second');
});
function act() { throw new Error('first'); }`,
  "2 emit('error') unheard": `const e = new (require('node:events'))();
function act() {
  const err = new Error('unheard');
  e.emit('error', err);
}`,
  '3 throw of an error made before': `const made = new Error('made before');
function act() {
  throw made;
}`,
};
const head = (stderr: string): string =>
  stderr
    .replaceAll('\r', '')
    .trim()
    .split('\n')
    .slice(0, 3)
    .map((line) => line.replace(/^\/\S*\//u, '').trim())
    .join(' | ');

test('the place in the fatal report', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const http = createServer();
  const server = upgradeServer({ server: http });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'zz-place',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  expect((await execLine(page, 'npm install')).exit).toBe(0);
  console.log(`Chromium ${browser.version()}`);
  for (const from of ['upgrade', 'net', 'timer'])
    for (const [name, act] of Object.entries(acts)) {
      const node = await runNodeOracle(`${act}\n${sources('127.0.0.1', port)[from]}`);
      // Not a loopback address for the guest: that is a server of the project.
      await writeOwnerFile(
        page,
        '/scratch/main.cjs',
        `${act}\n${sources('outside.localhost', port)[from]}`,
      );
      const rifty = await runOwnerCommand(page, 'node main.cjs', 20_000);
      console.log(
        `${from} / ${name}\n  Node  ${node.code}  ${head(node.stderr)}\n  rifty ${rifty.exit}  ${head(rifty.out)}`,
      );
    }
  await closeOwner(page);
  for (const client of server.clients) client.terminate();
  server.close(() => http.close());
});
