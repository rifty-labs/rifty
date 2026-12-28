/** Answers without a `Content-Type` in the preview: the browser finds the type, as on localhost (ADR-0688 §7). */
import { test } from '@playwright/test';
import { showsAsNode, untypedFiles } from '../fixtures/preview-untyped.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4717;

test('an answer without a type is shown as from a real Node server', async ({ page, browser }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-untyped',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(untypedFiles))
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
    await showsAsNode(page, browser, `/preview/${PORT}/`);
  } finally {
    await closeOwner(page);
  }
});
