/** A link with `download` saves the program's file, as from localhost (ADR-0690). */
import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import {
  downloadFiles,
  downloadsOf,
  frameGoes,
  ownTabSaves,
  shopFiles,
  shopSaves,
  withNode,
} from '../fixtures/preview-download.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import { openFrame } from './fixtures/page-address.ts';

const LOCK = 'bu-preview-download';
const PORT = 5173;

async function serve(page: Page, files: Record<string, string>, entry: string): Promise<void> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: LOCK,
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: LOCK,
      templateId: `browser-unit:${LOCK}`,
      files,
      firstMaterialization: { kind: 'install' },
      entryPath: `/${entry}`,
    },
  });
  if (files['/package.json']?.includes('dependencies')) {
    const { exit, out } = await execLine(page, 'npm install');
    expect(exit, out).toBe(0);
  }
  await page.evaluate(
    async ([url, line]) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      let log = '';
      const up = new Promise<void>((resolve) =>
        terminal.attach((chunk: string) => {
          log += chunk;
          if (/^up/m.test(log)) resolve();
        }),
      );
      const ended = terminal.run(line).exited.then(() => {
        throw new Error(log);
      });
      await Promise.race([up, ended]);
    },
    [sealedWorkbenchFixtureUrl, `node ${entry} ${PORT}`] as const,
  );
}

const inRoot = (files: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(files).map(([name, text]) => [`/${name}`, text]));

test('a file is saved as from a real Node server, and the page sees no more of it', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  await serve(
    page,
    { '/package.json': '{"private":true}', ...inRoot(downloadFiles) },
    'server.mjs',
  );
  try {
    await withNode(browser, async ({ rows, port }) => {
      const open = (path: string) => openFrame(page, `/preview/${PORT}/${path}`, 'program');
      expect(await downloadsOf(page, open, PORT, port)).toEqual(await rows);
      await frameGoes(page, open);
    });
    await ownTabSaves(page, `/preview/${PORT}/`);
  } finally {
    await closeOwner(page);
  }
});

test('an Express table of orders saves its files, by link and by FileSaver', async ({ page }) => {
  test.setTimeout(180_000);
  const manifest = readFileSync(
    new URL(`../registry-locks/${LOCK}/package.json`, import.meta.url),
    'utf8',
  );
  await serve(
    page,
    {
      '/package.json': manifest,
      ...registryLockFile('/package-lock.json', LOCK),
      ...inRoot(shopFiles),
    },
    'shop.mjs',
  );
  try {
    await shopSaves(page, await openFrame(page, `/preview/${PORT}/`, 'program'));
  } finally {
    await closeOwner(page);
  }
});
