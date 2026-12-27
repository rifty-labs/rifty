import { expect, test } from '@playwright/test';
import {
  prefetchedByRules,
  previewFetchedExpected,
  previewFetchedFiles,
} from '../fixtures/preview-streams.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4719;

test('a page gets the HTML it fetches as Node sends it, and a document made of it has WebSocket', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const node = await previewFetchedExpected(browser, true);
  const refused: string[] = [];
  page.on('console', (message) => {
    const text = message.text();
    if (/^Blocked script|^(?!\[rifty).*inline script/.test(text))
      refused.push(/script-src '[\w-]+'/.exec(text)?.[0] ?? text);
  });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-fetched',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(previewFetchedFiles))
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
    const rules = await prefetchedByRules(page, new URL(`/preview/${PORT}/`, page.url()).href);
    expect({ page: rifty, rules }).toEqual(node);
    // Once a document: the frame of a page whose policy forbids it, `/guarded` of each server. Never for one that runs no script.
    expect(refused.sort()).toEqual([
      "script-src 'nonce-a'",
      "script-src 'nonce-a'",
      "script-src 'self'",
    ]);
  } finally {
    await closeOwner(page);
  }
});
