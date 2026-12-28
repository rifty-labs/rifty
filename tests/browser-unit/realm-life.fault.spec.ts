/**
 * When a peer process is known to be gone, by every way a realm ends. A frozen tab is a
 * stopped process: its connections stay, as after SIGSTOP.
 */
import { type Page, expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

const realmLifeUrl = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/net/src/cross-realm/realm-life.ts`;

/** A Worker of `page` that holds its realm's lock; its name. */
const startRealm = (page: Page): Promise<string> =>
  page.evaluate((url) => {
    const source = `import { REALM, holdRealm } from ${JSON.stringify(new URL(url, location.href).href)};
      onmessage = ({ data }) => { if (data === 'close') close(); else for (;;); };
      await holdRealm();
      postMessage(REALM);`;
    const blob = new Blob([source], { type: 'text/javascript' });
    const worker = new Worker(URL.createObjectURL(blob), { type: 'module' });
    Object.assign(globalThis, { worker });
    return new Promise<string>((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = ({ message }) => reject(new Error(message));
    });
  }, realmLifeUrl);

const tell = (page: Page, message: 'close' | 'spin' | 'terminate') =>
  page.evaluate((message) => {
    const { worker } = globalThis as unknown as { worker: Worker };
    if (message === 'terminate') worker.terminate();
    else worker.postMessage(message);
  }, message);

const ENDS: Readonly<Record<string, (page: Page) => unknown>> = {
  'the worker is terminated': (page) => tell(page, 'terminate'),
  'the worker is terminated while it computes': async (page) => {
    await tell(page, 'spin');
    await tell(page, 'terminate');
  },
  'the worker closes itself': (page) => tell(page, 'close'),
  'the tab is closed': (page) => page.close(),
  'the tab is reloaded': (page) => page.reload(),
  // Not `chrome://crash`: its process lives on, locks held, while the OS writes the core dump (CI: over 40 s).
  'the renderer is killed': async (page) => {
    const killed = page.waitForEvent('crash');
    void page.goto('chrome://kill').catch(() => {});
    await killed;
  },
};

test('a peer hears a realm end however it ends, and not while its tab is frozen', async ({
  page,
  context,
}) => {
  await gotoHarness(page);
  const watch = (name: string) =>
    page.evaluate(
      async ({ url, name }) => {
        const { onRealmDeath } = await import(/* @vite-ignore */ url);
        const seen = globalThis as { heard?: Set<string> };
        seen.heard ??= new Set();
        onRealmDeath(name, new AbortController().signal, () => seen.heard?.add(name));
      },
      { url: realmLifeUrl, name },
    );
  const heard = (name: string) =>
    page.evaluate((name) => (globalThis as { heard?: Set<string> }).heard?.has(name), name);

  const frozen = await context.newPage();
  await gotoHarness(frozen);
  const stopped = await startRealm(frozen);
  await watch(stopped);
  const cdp = await context.newCDPSession(frozen);
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });

  for (const [how, end] of Object.entries(ENDS)) {
    await test.step(how, async () => {
      const peer = await context.newPage();
      await gotoHarness(peer);
      const name = await startRealm(peer);
      await watch(name);
      expect(await heard(name), `${how}: before`).toBe(false);
      await end(peer);
      await expect.poll(() => heard(name), { message: how, timeout: 10_000 }).toBe(true);
    });
  }
  expect(await heard(stopped)).toBe(false);
});

// Playwright holds each new window at its start, and the page with it: Chromium refuses the locks it grants then.
test('a lock refused while a debugger pauses the page is asked for again', async ({ page }) => {
  await gotoHarness(page);
  const refused = await page.evaluate(async (url) => {
    const { channelHeld } = await import(/* @vite-ignore */ url);
    const bare = () => navigator.locks.request('bare', { ifAvailable: true }, () => {});
    let over = false;
    const count = async (ask: () => Promise<unknown>) => {
      const errors: string[] = [];
      while (!over) await ask().catch(({ message }) => errors.push(message));
      return errors;
    };
    const counts = Promise.all([count(bare), count(() => channelHeld('fault:paused'))]);
    for (let i = 0; i < 40; i++) {
      window.open('')?.close();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    over = true;
    const [byBrowser, byRifty] = await counts;
    return { byBrowser: byBrowser.length > 0, byRifty };
  }, realmLifeUrl);
  expect(refused).toEqual({ byBrowser: true, byRifty: [] });
});

// Here, not in vitest: Node 24.16 still lists a request that was aborted.
test('a client stops watching a server that dropped it, its data unread', async ({ page }) => {
  await gotoHarness(page);
  const opened = await page.evaluate(async (url) => {
    const { createServer, request } = await import(
      /* @vite-ignore */ url.replace('cross-realm/realm-life.ts', 'http/index.ts')
    );
    const { switchingHead } = await import(
      /* @vite-ignore */ url.replace('cross-realm/realm-life.ts', 'http/upgrade-socket.ts')
    );
    const headers = {
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-key': 'AQIDBAUGBwgJCgsMDQ4PEA==',
    };
    const server = createServer();
    server.on('upgrade', (_req: unknown, socket: import('node:net').Socket) => {
      socket.on('error', () => {}).resume();
      socket.write(`${switchingHead(headers['sec-websocket-key'])}\r\n\r\n`);
      socket.write(Uint8Array.of(0x81, 2, 104, 105));
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const socket = await new Promise<import('node:net').Socket>((resolve, reject) => {
      const req = request({ port: server.address().port, headers });
      req.on('error', reject);
      req.on('upgrade', (_res: unknown, socket: import('node:net').Socket) => resolve(socket));
      req.end();
    });
    Object.assign(globalThis, { socket });
    return socket.destroyed;
  }, realmLifeUrl);
  expect(opened).toBe(false);
  const state = () =>
    page.evaluate(async () => {
      const { socket } = globalThis as unknown as { socket: import('node:net').Socket };
      const { pending } = await navigator.locks.query();
      const watches = pending?.filter(({ name }) => name?.startsWith('rifty:realm:'));
      return { unread: socket.readableLength, watches: watches?.length };
    });
  await expect.poll(state).toEqual({ unread: 4, watches: 0 });
});
