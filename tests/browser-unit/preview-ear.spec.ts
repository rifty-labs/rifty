/** The Worker by which a page hears the servers of its previews (ADR-0740), on the modules themselves. */
import { type Page, expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

// Playwright turns the back/forward cache off.
test.use({ launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } });

const net = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/net/src`;
const PORT = 4741;

/** A Worker of `page` that runs `source` with the server's side at hand; hears the page and answers it. */
const startWorker = (page: Page, source: string) =>
  page.evaluate(
    async ([net, source]) => {
      const at = (path: string) => JSON.stringify(new URL(net + path, location.href).href);
      const text = `import { openBacklog, serveSiblingRealms } from ${at('/cross-realm/loopback.ts')};
        const go = await new Promise((resolve) => { onmessage = ({ data }) => resolve(data); });
        ${source}
        postMessage('ready');`;
      const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
      const worker = new Worker(url, { type: 'module' });
      await new Promise((resolve, reject) => {
        worker.onmessage = resolve;
        worker.onerror = ({ message }) => reject(new Error(message));
        // Set to 1 by a page that is not paused: what a Worker waits for in its turn.
        const all = globalThis as unknown as { go?: Int32Array };
        all.go ??= new Int32Array(new SharedArrayBuffer(4));
        worker.postMessage(all.go);
      });
    },
    [net, source] as const,
  );
const servers = async (page: Page, source: string) => {
  const tab = await page.context().newPage();
  await gotoHarness(tab);
  await startWorker(tab, source);
  return tab;
};
const bridge = (page: Page, ports: number[]) =>
  page.evaluate(
    async ([net, ports]) => {
      const { bridgeCrossRealmPreview } = await import(/* @vite-ignore */ `${net}/page.ts`);
      const bridges = ports.map((port) => bridgeCrossRealmPreview(port, { table: false }));
      Object.assign(globalThis, { bridges });
    },
    [net, ports] as const,
  );
const ask = (page: Page, index = 0, method = 'GET') =>
  page.evaluate(
    async ([index, method]) => {
      const { bridges } = globalThis as unknown as { bridges: Bridge[] };
      const request = { url: 'http://localhost/', method, headers: {}, body: null };
      const answer = await (bridges[index] as Bridge).dispatchStruct(request);
      return `${answer.status} ${await answer.text()}`;
    },
    [index, method] as const,
  );
interface Bridge {
  dispatchStruct(request: object): Promise<Response>;
  dispose(): void;
}
const dispose = (page: Page, index: number) =>
  page.evaluate(
    (index) => (globalThis as unknown as { bridges: Bridge[] }).bridges[index]?.dispose(),
    index,
  );
const ears = async (page: Page) => {
  const names = await Promise.all(page.workers().map((worker) => worker.evaluate(() => self.name)));
  return names.filter((name) => name === 'rifty preview').length;
};

test('one Worker for the bridges of a page, gone with the last of them or with the page', async ({
  page,
}) => {
  await servers(
    page,
    `for (const port of [${PORT}, ${PORT + 1}]) serveSiblingRealms(port, () => new Response(String(port)));`,
  );
  await gotoHarness(page);
  expect(await ears(page)).toBe(0);
  await bridge(page, [PORT, PORT + 1]);
  expect(await Promise.all([ask(page), ask(page, 1)])).toEqual([`200 ${PORT}`, `200 ${PORT + 1}`]);
  expect(await ears(page)).toBe(1);
  await dispose(page, 0);
  expect(await ask(page, 1)).toBe(`200 ${PORT + 1}`);
  expect(await ears(page)).toBe(1);
  await dispose(page, 1);
  await expect.poll(() => page.workers().length).toBe(0);

  await bridge(page, [PORT]);
  expect(await ask(page)).toBe(`200 ${PORT}`);
  await page.goto('/unit-harness.html?away');
  await expect.poll(() => page.workers().length).toBe(0);
  await page.goBack();
  await gotoReady(page);
  // The page that bridges holds a Web Lock: Chromium does not keep it, and loads it anew.
  expect(await page.evaluate(() => 'bridges' in globalThis)).toBe(false);
  expect(page.workers()).toHaveLength(0);
  await bridge(page, [PORT]);
  expect(await ask(page)).toBe(`200 ${PORT}`);
  expect(await ears(page)).toBe(1);
});
const gotoReady = (page: Page) =>
  expect(page.locator('#browser-unit-harness')).toHaveAttribute('data-status', 'ready');

test('the last word of a page that gives up its bridge still comes', async ({ page }) => {
  const tab = await servers(
    page,
    `serveSiblingRealms(${PORT}, () => new Response(new ReadableStream({
      start: (controller) => controller.enqueue(new Uint8Array(1)),
      cancel: () => new BroadcastChannel('ear-left').postMessage('left'),
    })));`,
  );
  await tab.evaluate(() => {
    const channel = new BroadcastChannel('ear-left');
    Object.assign(globalThis, {
      left: new Promise((resolve) => {
        channel.onmessage = ({ data }) => resolve(data);
      }),
    });
  });
  await gotoHarness(page);
  await bridge(page, [PORT]);
  await page.evaluate(async () => {
    const [bridge] = (globalThis as unknown as { bridges: Bridge[] }).bridges as [Bridge];
    const request = { url: 'http://localhost/', method: 'GET', headers: {}, body: null };
    const answer = await bridge.dispatchStruct(request);
    bridge.dispose();
    await answer.body?.cancel();
  });
  await expect.poll(() => page.workers().length).toBe(0);
  expect(await tab.evaluate(() => (globalThis as unknown as { left: unknown }).left)).toBe('left');
});

test('a policy that forbids the Worker: the page hears for itself, and says so', async ({
  page,
}) => {
  await servers(page, `serveSiblingRealms(${PORT}, () => new Response('heard'));`);
  await page.route('**/unit-harness.html', async (route) => {
    const response = await route.fetch();
    const headers = { ...response.headers(), 'content-security-policy': "worker-src 'self'" };
    await route.fulfill({ response, headers });
  });
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await gotoHarness(page);
  await bridge(page, [PORT, PORT]);
  expect([await ask(page), await ask(page, 1)]).toEqual(['200 heard', '200 heard']);
  expect(await ears(page)).toBe(0);
  expect(warnings.filter((text) => text.includes('[rifty/net]'))).toEqual([
    expect.stringContaining('has no Worker of its own'),
  ]);
});

// ADR-0731: the next owner of a port tells the client of a request it kept to send it again.
test('a port changes hands while a debugger pauses the page: only its first owner runs the request', async ({
  page,
}) => {
  // The first owner is busy until the page is paused; then it hears the request, runs it, and lets the port go.
  const tab = await servers(
    page,
    `const said = new BroadcastChannel('ear-owners');
    const stop = serveSiblingRealms(${PORT}, async () => {
      stop();
      said.postMessage('first ran it');
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return new Response('first');
    });
    said.onmessage = ({ data }) => {
      if (data !== 'compute') return;
      said.postMessage('computes');
      Atomics.wait(go, 0, 0);
    };`,
  );
  await startWorker(
    tab,
    `const said = new BroadcastChannel('ear-owners');
    openBacklog(${PORT}, () => {}).settled();
    said.onmessage = ({ data }) => {
      if (data !== 'first ran it') return;
      serveSiblingRealms(${PORT}, () => {
        said.postMessage('second ran it');
        return new Response('second');
      });
      said.postMessage('second serves');
    };`,
  );
  await tab.evaluate(() => {
    const said = new BroadcastChannel('ear-owners');
    const heard: string[] = [];
    said.onmessage = ({ data }) => heard.push(data);
    Object.assign(globalThis, { said, heard });
  });
  const heard = () => tab.evaluate(() => (globalThis as unknown as { heard: string[] }).heard);
  await gotoHarness(page);
  await bridge(page, [PORT]);
  const debug = await page.context().newCDPSession(page);
  await debug.send('Debugger.enable');
  const paused = new Promise((resolve) => debug.once('Debugger.paused', resolve));
  await page.evaluate(
    async ([net, port]) => {
      const { portName } = await import(/* @vite-ignore */ `${net}/cross-realm/loopback.ts`);
      const channel = new BroadcastChannel(portName(port));
      channel.onmessage = ({ data }) => {
        if (!data.requestId) return;
        channel.close();
        // Its request is out, and unanswered.
        // biome-ignore lint/suspicious/noDebugger: the pause under test
        debugger;
      };
    },
    [net, PORT] as const,
  );
  await tab.evaluate(() =>
    (globalThis as unknown as { said: BroadcastChannel }).said.postMessage('compute'),
  );
  await expect.poll(heard).toContain('computes');
  const answer = ask(page, 0, 'POST');
  await paused;
  await tab.evaluate(() => {
    const { go } = globalThis as unknown as { go: Int32Array };
    Atomics.store(go, 0, 1);
    Atomics.notify(go, 0);
  });
  await expect.poll(heard).toContain('second serves');
  await debug.send('Debugger.resume');
  expect(await answer).toBe('200 first');
  expect((await heard()).filter((text) => text.endsWith('ran it'))).toEqual(['first ran it']);
});
