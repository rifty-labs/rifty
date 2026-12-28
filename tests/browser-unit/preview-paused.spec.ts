import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4722;
const COUNT = 20;
const MAIN = `const http = require('node:http');
const { createHash } = require('node:crypto');
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<!doctype html><title>paused</title><body>');
});
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
});
server.listen(${PORT}, () => console.log('up'));`;

// Playwright holds each new window at its start, and every page of the process with it. Chromium refuses
// the Web Locks it grants in that pause; a WebSocket of its own does not notice.
test('sockets made while a debugger pauses the page open', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-paused',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/main.cjs', MAIN);
    await page.evaluate(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      const up = new Promise<void>((resolve) =>
        terminal.attach((chunk: string) => chunk.includes('up') && resolve()),
      );
      terminal.run('node main.cjs');
      await up;
    }, sealedWorkbenchFixtureUrl);
    const seen = await page.evaluate(
      async ([src, count]) => {
        const frame = document.createElement('iframe');
        frame.src = src;
        const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
        document.body.append(frame);
        await loaded;
        const view = frame.contentWindow as Window & typeof globalThis;
        const sockets = Array.from({ length: count }, () => {
          // A realm of its own, that asks for its lock now.
          const inner = view.document.body.appendChild(view.document.createElement('iframe'));
          const { WebSocket } = inner.contentWindow as Window & typeof globalThis;
          const socket = new WebSocket(`ws://${view.location.host}/`);
          const said = new Promise<string>((resolve) => {
            socket.onopen = () => resolve('open');
            socket.onerror = () => resolve('error');
            setTimeout(resolve, 10_000, 'nothing');
          });
          view.open('about:blank')?.close();
          return said;
        });
        return Promise.all(sockets);
      },
      [`/preview/${PORT}/`, COUNT] as const,
    );
    expect(seen).toEqual(Array(COUNT).fill('open'));
  } finally {
    await closeOwner(page);
  }
});
