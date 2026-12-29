import { type Page, expect, test } from '@playwright/test';
import {
  answerInPause,
  lostAnswers,
  pausedAnswers,
  slowRoute,
} from '../fixtures/preview-paused.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4722;
const channelUrl = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/net/src/ws/channel.ts`;
const COUNT = 20;
const MAIN = `const http = require('node:http');
const { createHash } = require('node:crypto');
const ran = [];
const server = http.createServer((req, res) => {
  ${slowRoute}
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

async function withServer(page: Page, run: () => Promise<void>): Promise<void> {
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
    await run();
  } finally {
    await closeOwner(page);
  }
}

// Playwright holds each new window at its start, and every page of the process with it. Chromium refuses
// the Web Locks it grants in that pause; a WebSocket of its own does not notice.
test('sockets made while a debugger pauses the page open', async ({ page }) => {
  await withServer(page, async () => {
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
  });
});

// A page's `open` goes to its server through the host's page, which loses the messages that come in a pause.
test('a socket made while a debugger pauses the host opens after it', async ({ page }) => {
  await withServer(page, async () => {
    // A tab of its own: a pause of the host does not hold it.
    const tab = await page.context().newPage();
    await tab.goto(`/preview/${PORT}/`);
    const debug = await page.context().newCDPSession(page);
    await debug.send('Debugger.enable');
    const paused = new Promise((resolve) => debug.once('Debugger.paused', resolve));
    const name: string = await page.evaluate(
      async ([url, port]) => (await import(/* @vite-ignore */ url)).portChannelNameForPort(port),
      [channelUrl, PORT] as const,
    );
    const heard = page.evaluateHandle((name) => {
      const types: string[] = [];
      const host = new BroadcastChannel(name);
      host.onmessage = ({ data }) => data.passed || types.push(data.type);
      // biome-ignore lint/suspicious/noDebugger: the pause under test
      debugger;
      return types;
    }, name);
    await paused;
    const said = await tab.evaluateHandle(async (name) => {
      const peer = new BroadcastChannel(name);
      const asked = new Promise((resolve) => {
        peer.onmessage = ({ data }) => data.type === 'probe' && resolve(data);
      });
      const socket = new WebSocket(`ws://${location.host}/`);
      const end = new Promise<string>((resolve) => {
        socket.onopen = () => resolve('open');
        socket.onerror = () => resolve('error');
        setTimeout(resolve, 10_000, 'nothing');
      });
      // It has waited a second for an answer to its `open`.
      await asked;
      return { end };
    }, name);
    await debug.send('Debugger.resume');
    expect(await said.evaluate(({ end }) => end)).toBe('open');
    // A channel of the page itself missed it, and no second one was needed.
    expect(await (await heard).jsonValue()).not.toContain('open');
  });
});

test('an answer of a server that closed comes while a debugger pauses the host', async ({
  page,
}) => {
  await withServer(page, async () => {
    const said = await answerInPause(page, `/preview/${PORT}/`, PORT, 'POST', '/closes');
    expect(said).toEqual({ status: 200, text: 'done' });
  });
});

for (const { method, ...said } of pausedAnswers)
  test(`a ${method} whose answer comes while a debugger pauses the host`, async ({ page }) => {
    await withServer(page, async () => {
      expect(await answerInPause(page, `/preview/${PORT}/`, PORT, method)).toEqual(said);
    });
  });

for (const { method, ...said } of lostAnswers)
  test(`a page that may start no Worker of its own loses the answer to a ${method} in a pause`, async ({
    page,
  }) => {
    await page.route('**/unit-harness.html', async (route) => {
      const response = await route.fetch();
      const headers = { ...response.headers(), 'content-security-policy': "worker-src 'self'" };
      await route.fulfill({ response, headers });
    });
    await withServer(page, async () => {
      expect(await answerInPause(page, `/preview/${PORT}/`, PORT, method)).toEqual(said);
    });
  });
