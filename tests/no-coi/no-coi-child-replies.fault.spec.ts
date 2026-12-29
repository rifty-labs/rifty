import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Page, test as base, chromium, expect } from '@playwright/test';

/**
 * ADR-0737: a child's answers come by a file in the origin's private storage. The same child programs on
 * both ways: no-coi-child-processes.spec.ts. Frames and refusals: child-reply-file.fault.test.ts.
 */
// A user's profile is on the disk; Playwright's own contexts keep this storage in memory, a slower one. It
// turns the back/forward cache off too, and its headless shell has none.
const test = base.extend({
  context: async ({ baseURL }, use, testInfo) => {
    const context = await chromium.launchPersistentContext(testInfo.outputPath('profile'), {
      baseURL,
      channel: 'chromium',
      ignoreDefaultArgs: ['--disable-back-forward-cache'],
    });
    await use(context);
    await context.close();
  },
});
test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium has such handles');
const root = process.cwd().replaceAll('\\', '/');
const files = {
  'parent.cjs': `require('node:child_process').spawn('node', ['child.cjs'], { stdio: 'inherit' });`,
  'nested.cjs': `
const left = Number(process.argv[2]);
const own = globalThis[Symbol.for('rifty.realm.v1')]?.[Symbol.for('rifty.runtime-js.child-replies.v1')];
if (own) console.log('way', own.path);
if (left) require('node:child_process').spawn('node', ['nested.cjs', left - 1], { stdio: 'inherit' });`,
  'child.cjs': `
const fs = require('node:fs');
const { path, refused } = globalThis[Symbol.for('rifty.realm.v1')][Symbol.for('rifty.runtime-js.child-replies.v1')];
console.log('way', path, refused ?? '');
const big = 'rifty '.repeat(500_000);
fs.writeFileSync('big.txt', big);
let reads = 0;
let failed = '';
const turn = () => {
  for (const until = Date.now() + 100; Date.now() < until; reads++) {
    try {
      if (fs.readFileSync('big.txt', 'utf8') !== big) throw new Error('another text');
    } catch ({ message }) {
      if (message !== failed) console.log('failed', (failed = message), fs.statSync('big.txt').size);
    }
  }
  console.log('reads', reads);
  setTimeout(turn, 0);
};
turn();`,
};

/** A tab with a program whose child reads without a pause. */
async function open(page: Page) {
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      for (const [path, body] of Object.entries(files))
        await sandbox.fs.writeFile(`/app/${path}`, body);
      Object.assign(globalThis, { sandbox, out: '' });
    },
    { root, files },
  );
  const out = () => page.evaluate(() => Reflect.get(globalThis, 'out') as string);
  const reads = async () => Number((await out()).match(/reads (\d+)\n$/)?.[1] ?? 0);
  return {
    out,
    /** The child reads on: its answers come. */
    async reading() {
      const before = await reads();
      await expect.poll(reads, { timeout: 30_000 }).toBeGreaterThan(before);
    },
    start: () =>
      page.evaluate(() => {
        const run = Reflect.get(globalThis, 'sandbox')
          .project({ root: '/app' })
          .run('node parent.cjs');
        run.onOutput(({ chunk }: { chunk: string }) => {
          Reflect.set(globalThis, 'out', Reflect.get(globalThis, 'out') + chunk);
        });
      }),
  };
}

/** The reply files in the origin's private storage: name, and how many bytes of an answer it holds. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const top = await navigator.storage.getDirectory();
    const replies = await top.getDirectoryHandle('.rifty-child-replies', { create: true });
    const found: Record<string, number> = {};
    // It changes while it is read: -1.
    for await (const [name, file] of (
      replies as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }
    ).entries())
      found[name] = await file
        .getFile()
        .then((now) => now.arrayBuffer())
        .then(
          (bytes) => new Uint8Array(bytes).filter(Boolean).length,
          () => -1,
        );
    return found;
  });

test('a tab closed while its child waits: the next tab removes what it left, another tab reads on', async ({
  context,
}) => {
  test.setTimeout(180_000);
  const [closed, other, next] = [
    await context.newPage(),
    await context.newPage(),
    await context.newPage(),
  ];
  const dead = await open(closed);
  await dead.start();
  await dead.reading();
  const left = Object.keys(await stored(closed));
  expect(left).toHaveLength(1);
  const living = await open(other);
  await living.start();
  await living.reading();
  // An answer such a tab had not taken, whatever moment the kill met.
  await other.evaluate(async () => {
    const top = await navigator.storage.getDirectory();
    const replies = await top.getDirectoryHandle('.rifty-child-replies');
    const name = '00000000-0000-4000-8000-000000000001.1';
    const file = await (await replies.getFileHandle(name, { create: true })).createWritable();
    await file.write('\u0001\0\0\0 text of a project');
    await file.close();
  });
  // No code of a closed tab runs, nor of its Workers: what a crash leaves (its event is not sure to come).
  await closed.close();
  const [realm] = (left[0] as string).split('.');
  await expect
    .poll(() =>
      other.evaluate(async () => (await navigator.locks.query()).held?.map(({ name }) => name)),
    )
    .not.toContain(`rifty-child-replies:${realm}`);
  expect(Object.keys(await stored(other))).toContain(left[0]);
  const fresh = await open(next);
  await fresh.start();
  await fresh.reading();
  // An empty file may stay for an hour: it holds nothing.
  await expect
    .poll(async () => {
      const now = await stored(next);
      return [...left, '00000000-0000-4000-8000-000000000001.1'].map((name) => now[name] ?? 0);
    })
    .toEqual([0, 0]);
  await living.reading();
  expect(await living.out()).toMatch(/^way file \n(reads \d+\n)+$/);
});

test('a child and its own child both get their answers by a file', async ({ page }) => {
  await open(page);
  const out = await page.evaluate(
    async () =>
      (
        await Reflect.get(globalThis, 'sandbox').project({ root: '/app' }).run('node nested.cjs 2')
          .completion
      ).stdout,
  );
  expect(out).toBe('way file\nway file\n');
});

test('storage at the root of the origin does not take the reply files for an old layout', async ({
  page,
}) => {
  const tab = await open(page);
  await tab.start();
  await tab.reading();
  expect(Object.keys(await stored(page))).toHaveLength(1);
  const told = await page.evaluate(async (root) => {
    Reflect.get(globalThis, 'sandbox').dispose();
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const messages: string[] = [];
    const say = (...args: unknown[]) => messages.push(args.map(String).join(' '));
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { persistence: 'required' },
      logger: { warn: say, error: say },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    sandbox.dispose();
    return messages;
  }, root);
  expect(told).toEqual([]);
});

test('the disk is full: a child under way reads on, one started then has the Service Worker', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const tab = await open(page);
  await tab.start();
  await tab.reading();
  const cdp = await context.newCDPSession(page);
  const origin = new URL(page.url()).origin;
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 });
  try {
    // Each piece of the file is over what the child keeps on the disk.
    await tab.reading();
    await tab.reading();
    const second = await context.newPage();
    const late = await open(second);
    await late.start();
    await late.reading();
    expect(await late.out()).toMatch(
      /^way service-worker (Error: .* did not take 65536 bytes: no room\?|QuotaExceededError: .*)\n(reads \d+\n)+$/,
    );
    await second.close();
  } finally {
    await cdp.send('Storage.overrideQuotaForOrigin', { origin });
  }
  await tab.reading();
  expect(await tab.out()).toMatch(/^way file \n(reads \d+\n)+$/);
});

test('a page left while its child reads, and come back to: the child reads on', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const elsewhere = createServer((_, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<p>elsewhere');
  }).listen(0);
  try {
    // Vite's own: an open socket keeps a page out of the cache.
    await page.addInitScript(() => {
      Reflect.set(
        globalThis,
        'WebSocket',
        class extends EventTarget {
          send() {}
          close() {}
        },
      );
      addEventListener('pageshow', ({ persisted }) => {
        Reflect.set(globalThis, 'persisted', persisted);
      });
    });
    const tab = await open(page);
    await tab.start();
    await tab.reading();
    for (const _ of [1, 2, 3]) {
      await page.goto(`http://localhost:${(elsewhere.address() as AddressInfo).port}/`);
      await page.goBack({ waitUntil: 'commit' });
      await expect.poll(() => page.evaluate(() => Reflect.get(globalThis, 'persisted'))).toBe(true);
      await tab.reading();
    }
    expect(await tab.out()).toMatch(/^way file \n(reads \d+\n)+$/);
  } finally {
    elsewhere.close();
  }
});
