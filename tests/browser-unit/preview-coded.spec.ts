import { expect, test } from '@playwright/test';
import { previewCodedExpected, previewCodedFiles } from '../fixtures/preview-streams.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4714;

test('a page reads what a server compressed unasked, as from Node', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const expected = await previewCodedExpected(browser);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-coded',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(previewCodedFiles))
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
    expect(rifty).toEqual(expected);
  } finally {
    await closeOwner(page);
  }
});
