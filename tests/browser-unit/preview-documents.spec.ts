import { expect, test } from '@playwright/test';
import { previewDocumentFiles, previewDocumentsInNode } from '../fixtures/preview-streams.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4713;

// ADR-0688 §7: a script goes into each of them, and nothing else changes.
test('documents look in the preview as Node serves them: charsets, codings, damage', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const node = (await previewDocumentsInNode(browser)) as { coded: object };
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-documents',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(previewDocumentFiles))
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
    expect(rifty).toEqual({
      ...node,
      coded: {
        ...node.coded,
        // The browser's own decoder lets these pass, `DecompressionStream` does not: broken, never cut short.
        'gzip with a wrong sum': 'TypeError',
        'gzip with bytes behind': 'TypeError',
        'deflate with bytes behind': 'TypeError',
      },
    });
  } finally {
    await closeOwner(page);
  }
});
