import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Page, expect, test } from '@playwright/test';
import {
  previewSocketFiles,
  previewSocketsInNode,
  previewSocketsInPreview,
} from '../fixtures/preview-streams.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4714;

// ADR-0189: a Worker of the page has the page's WebSocket, and a server's end is told as in Node.
test("WebSockets of a page and of its Workers tell what Node's server gives them, its death too", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const node = await previewSocketsInNode(browser);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-sockets',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(previewSocketFiles))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    await page.evaluate(
      async ([url, port]) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        const up = new Promise<void>((resolve) =>
          terminal.attach((chunk: string) => chunk.includes('up') && resolve()),
        );
        terminal.run(`node main.mjs ${port}`);
        await up;
      },
      [sealedWorkbenchFixtureUrl, PORT] as const,
    );
    const rifty = await page.evaluate(async (src) => {
      const frame = document.createElement('iframe');
      frame.src = src;
      document.body.append(frame);
      const view = () => frame.contentWindow as Window & { result?: unknown };
      while (view().result === undefined) await new Promise((resolve) => setTimeout(resolve, 50));
      return view().result;
    }, `/preview/${PORT}/`);
    expect(rifty).toEqual(previewSocketsInPreview(node));
  } finally {
    await closeOwner(page);
  }
});

// ADR-0702: every page of a preview says `Origin: http://localhost:<port>`, so no other site may ask.
test('a page of another site reaches no server of the project', async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const port = PORT + 1;
  const site = new URL(String(baseURL)).origin;
  const foreign = createServer((_, res) => res.end('foreign')).listen(0, '127.0.0.1');
  await once(foreign, 'listening');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-foreign',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(
      page,
      '/scratch/main.mjs',
      `import http from 'node:http';
const asked = [];
http.createServer((req, res) => {
  if (req.url === '/asked') return res.end(JSON.stringify(asked));
  asked.push(req.url);
  res.end('mine');
}).on('upgrade', (req, socket) => { asked.push(req.url); socket.end(); })
  .listen(${port}, () => console.log('up'));`,
    );
    await page.evaluate(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      const up = new Promise<void>((resolve) =>
        terminal.attach((chunk: string) => chunk.includes('up') && resolve()),
      );
      terminal.run('node main.mjs');
      await up;
    }, sealedWorkbenchFixtureUrl);
    /** What a preview page's script posts for a socket. */
    const knock = (from: Page, path: string) =>
      from.evaluate(
        ([port, path]) => {
          const name = `rifty:ws:websocket-port.local:${port}/__rifty_ws`;
          const channel = new BroadcastChannel(name);
          const url = `ws://localhost:${port}/${path}`;
          const origin = `http://localhost:${port}`;
          channel.postMessage({ type: 'open', cid: path, url, origin, protocols: [], realm: path });
        },
        [port, path] as const,
      );
    const other = await page.context().newPage();
    await other.goto(`http://127.0.0.1:${(foreign.address() as AddressInfo).port}/`);
    await knock(other, 'foreign');
    await other.evaluate(
      (url) => fetch(url, { mode: 'no-cors' }).catch(() => undefined),
      `${site}/preview/${port}/fetched`,
    );
    // The same knock of a page of this site is heard.
    await knock(page, 'own');
    const asked = () =>
      page.evaluate(async (url) => (await fetch(url)).json(), `/preview/${port}/asked`);
    await expect.poll(asked).toEqual(['/own']);
  } finally {
    await closeOwner(page);
    foreign.close();
  }
});
