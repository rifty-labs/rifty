/**
 * A body without a type that Chromium knows by its start, open, ended or broken, is shown in the preview as
 * from localhost (ADR-0688 §7), and has the page's script only as HTML.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type BrowserContext, expect, test } from '@playwright/test';
import { serveByNode } from '../fixtures/node-server.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const dir = new URL('../fixtures/preview-sniffed/', import.meta.url);
const files = Object.fromEntries(
  ['main.mjs', 'page.html'].map((name) => [name, readFileSync(new URL(name, dir), 'utf8')]),
);
const PORT = 4718;

interface Seen {
  readonly seen: string;
  readonly scripted: boolean;
  download?: true;
}

/** What frames show of every case, the page split over tabs at `bases`, and which of them were saved. */
async function shownOf(
  context: BrowserContext,
  bases: readonly string[],
): Promise<Record<string, Seen>> {
  const tabs = await Promise.all(
    bases.map(async (base, i) => {
      const tab = await context.newPage();
      const saved: string[] = [];
      tab.on('download', (download) => {
        saved.push(new URL(download.url()).searchParams.get('name') as string);
        download.cancel().catch(() => {});
      });
      await tab.goto(`${base}page?slice=${i}/${bases.length}`);
      await tab.waitForFunction('globalThis.result !== undefined', undefined, {
        timeout: 150_000,
        polling: 500,
      });
      const seen = (await tab.evaluate('result')) as Record<string, Seen>;
      for (const name of saved) if (seen[name]) seen[name].download = true;
      await tab.close();
      return seen;
    }),
  );
  return Object.assign({}, ...tabs);
}

/** Five hosts of a real Node server: a host has 6 connections, and open answers hold theirs. */
const HOSTS = ['a', 'b', 'c', 'd', 'e'];

test('a body Chromium knows by its start is shown as from a real Node server', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const { ports, stop } = await serveByNode(fileURLToPath(new URL('main.mjs', dir)));
  const context = await browser.newContext();
  let node: Record<string, Seen>;
  try {
    node = await shownOf(
      context,
      HOSTS.map((host) => `http://${host}.localhost:${ports[0]}/`),
    );
  } finally {
    await context.close();
    stop();
  }
  expect(Object.values(node).some(({ scripted }) => scripted)).toBe(false);

  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-sniffed',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(files))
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
    const base = new URL(`/preview/${PORT}/`, page.url()).href;
    const preview = await shownOf(
      page.context(),
      HOSTS.map(() => base),
    );
    // The script goes into what localhost shows as HTML, and into nothing else.
    const scripted = Object.fromEntries(
      Object.entries(node).map(([name, { seen, download }]) => [
        name,
        { seen, scripted: seen.startsWith('text/html'), ...(download && { download }) },
      ]),
    );
    expect(preview).toEqual(scripted);
  } finally {
    await closeOwner(page);
  }
});
