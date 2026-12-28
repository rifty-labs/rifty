import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import {
  fromHost,
  fromOutside,
  openSite,
  previewFormFiles,
  previewForms,
  previewRequestFiles,
  previewRequestsInNode,
  previewRequestsInPreview,
  sendForms,
  throughSite,
  throughSiteInPreview,
} from '../fixtures/preview-streams.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import { openFrame } from './fixtures/page-address.ts';

const PORT = 4741;

/** The host's page at `/`, as the playground is. */
async function hostAtRoot(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/',
    async (route) =>
      route.fulfill({
        response: await route.fetch({
          url: `${new URL(route.request().url()).origin}/unit-harness.html`,
        }),
      }),
  );
  await page.goto('/');
  await expect(page.locator('#browser-unit-harness')).toHaveAttribute('data-status', 'ready');
}

async function start(page: Page, entry: string): Promise<void> {
  await page.evaluate(
    async ([url, line]) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      const up = new Promise<void>((resolve) =>
        terminal.attach((chunk: string) => /^up/m.test(chunk) && resolve()),
      );
      terminal.run(line);
      await up;
    },
    [sealedWorkbenchFixtureUrl, `node ${entry} ${PORT}`] as const,
  );
}

// ADR-0702: `Host`, `Origin`, `Referer` and `Sec-Fetch-*` as of a page on `http://localhost:<port>`.
test("a server is told of a page's requests what Node's is, and of another site's", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const site = await openSite();
  const outside = site.url;
  const node = (await previewRequestsInNode(browser, outside)) as Record<string, unknown>;
  await hostAtRoot(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-requests',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(previewRequestFiles))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    await start(page, 'main.mjs');
    const tab = await page.context().newPage();
    const preview = new URL(`/preview/${PORT}/`, page.url()).href;
    // Before a page of the program is open, and beside one.
    expect(await fromOutside(tab, outside, preview)).toEqual(node.outside);
    await page.evaluate((src) => {
      const frame = document.createElement('iframe');
      frame.name = 'program';
      frame.src = src;
      document.body.append(frame);
    }, `${preview}start`);
    const view = (name: string) => page.frame('program')?.evaluate(`globalThis.${name}`);
    await expect.poll(() => view('missing'), { timeout: 15_000 }).toEqual([]);
    expect(await view('result')).toEqual(previewRequestsInPreview(node, new URL(preview).origin));
    const host = await fromHost(page, preview);
    // A page in isolation lets no other site into its frame: a tab of the program, its `/` open beside.
    const beside = async () => {
      await tab.goto(preview);
      return tab;
    };
    expect(await throughSite(beside, outside, preview)).toEqual(
      throughSiteInPreview(node.through as Record<string, string>),
    );
    expect(await fromOutside(tab, outside, preview)).toEqual({
      ...(node.outside as object),
      ...host,
    });
  } finally {
    await closeOwner(page);
    site.close();
  }
});

test('an Express server takes the form of its own page at `/`, helmet or not, as in Node', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const lock = 'bu-preview-download';
  const manifest = new URL(`../registry-locks/${lock}/package.json`, import.meta.url);
  await hostAtRoot(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-forms',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: lock,
      templateId: 'browser-unit:bu-preview-forms',
      files: {
        '/package.json': readFileSync(manifest, 'utf8'),
        ...registryLockFile('/package-lock.json', lock),
        '/main.mjs': previewFormFiles['main.mjs'] as string,
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/main.mjs',
    },
  });
  try {
    const { exit, out } = await execLine(page, 'npm install');
    expect(exit, out).toBe(0);
    await start(page, 'main.mjs');
    const open = (i: number) => openFrame(page, `/preview/${PORT + i}/`, `shop${i}`);
    expect(await sendForms(open)).toEqual(previewForms.preview);
  } finally {
    await closeOwner(page);
  }
});
