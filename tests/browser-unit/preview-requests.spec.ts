import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import {
  fromOutside,
  previewRequestFiles,
  previewRequestsInNode,
  previewRequestsInPreview,
} from '../fixtures/preview-streams.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4741;

// ADR-0702: `Host`, `Origin`, `Referer` and `Sec-Fetch-*` as of a page on `http://localhost:<port>`.
test("a server is told of a page's requests what Node's is, and of another site's", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const site = createServer((_, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html>');
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const outside = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  const node = (await previewRequestsInNode(browser, outside)) as Record<string, unknown>;
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-requests',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(previewRequestFiles))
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
    expect(await view('result')).toEqual(previewRequestsInPreview(node.page));
    expect(await fromOutside(tab, outside, preview)).toEqual(node.outside);
  } finally {
    await closeOwner(page);
    site.close();
  }
});
