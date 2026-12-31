import { expect, test } from '@playwright/test';
import { previewStreamBreakFiles, previewStreamBreaksInNode } from '../fixtures/preview-streams.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4711;

/** Node's, but where the preview differs (compat: answers shown in the preview). */
function inPreview(node: Record<string, string>): Record<string, string> {
  const seen = { ...node };
  // A server that leaves before its head: a 502 with the reason, not a failed connection.
  for (const name of ['POST accept', 'GET']) seen[`${name} before`] = '502 "socket hang up" done';
  // A GET `fetch` that asks as an `EventSource` does is told what it is: a stream that broke ends.
  for (const at of ['head', 'middle', 'last'])
    seen[`GET both ${at}`] = `200 ${node[`GET both ${at}`]?.replace(/ TypeError$/, '')} done`;
  return seen;
}

// C04. An event stream that breaks, through the service worker and from Node on localhost.
test('an event stream the server breaks is broken for a fetch, lost for an EventSource: as in Node', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const node = (await previewStreamBreaksInNode(browser)) as Record<string, string>;
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-stream-breaks',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(previewStreamBreakFiles))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    await page.evaluate(
      async ([url, port]) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        terminal.run(`node main.mjs ${port}`);
        await new Promise<void>((resolve) =>
          terminal.attach((chunk: string) => chunk.includes('up') && resolve()),
        );
      },
      [sealedWorkbenchFixtureUrl, PORT] as const,
    );
    const rifty = await page.evaluate(async (src) => {
      const frame = document.createElement('iframe');
      frame.src = src;
      document.body.append(frame);
      const view = () => frame.contentWindow as Window & { result?: unknown };
      while (view().result === undefined) await new Promise((resolve) => setTimeout(resolve, 100));
      return view().result;
    }, `/preview/${PORT}/`);
    expect(rifty).toEqual(inPreview(node));
  } finally {
    await closeOwner(page);
  }
});
