import { expect, test } from '@playwright/test';
import { previewStreamFiles, previewStreamsInNode } from '../fixtures/preview-streams.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4710;

// ADR-0688. More than 30 s: the preview once gave up on an answer that took so long.
test('answers stream through the preview, and end with either side: as in Node', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  // A browser opens six connections to one server: Node's page has room for four of these.
  const node = previewStreamsInNode(browser, 'late=0&bytes=2e8&events=4&dies');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-streams',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(previewStreamFiles))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    await page.evaluate(
      async ([url, port]) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        const run = terminal.run(`node main.mjs ${port}`);
        await new Promise<void>((resolve) =>
          terminal.attach((chunk: string) => chunk.includes('up') && resolve()),
        );
        Reflect.set(globalThis, 'stopServer', async () => {
          run.signal('SIGINT');
          await run.exited;
        });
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
    }, `/preview/${PORT}/?late=31000&bytes=2e8&events=10&dies`);
    expect(rifty).toEqual(await node);
    // A page of ours answers for a server that is gone; a browser's own request fails.
    expect(
      await page.evaluate(async () => {
        const { never } = document.querySelector('iframe')?.contentWindow as unknown as {
          never: Promise<unknown>;
        };
        await Reflect.get(globalThis, 'stopServer')();
        return never;
      }),
    ).toBe(502);
  } finally {
    await closeOwner(page);
  }
});
