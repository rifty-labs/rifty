import { expect, test } from '@playwright/test';
import { previewShadowedFiles, previewShadowedInNode } from '../fixtures/preview-streams.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4716;
const workers = {
  own: 'hi',
  URL: 'hi',
  EventTarget: 'hi',
  Map: 'hi',
  importScripts: 'hi',
  proto: 'hi',
  protoFunction: 'hi',
  frozen: 'hi',
  navigator: 'hi',
  structuredClone: 'hi',
  console: 'hi',
  origin: 'hi',
  originOther: 'hi',
  Object: 42,
  plain: 42,
  every: 'hi',
};
const pages = {
  own: 'hi',
  URL: 'hi',
  EventTarget: 'hi',
  Object: 'hi',
  BroadcastChannel: 'hi',
  function: 'hi',
  origin: 'hi',
  originFunction: 'hi',
};
const shared = {
  own: 'hi',
  URL: 'hi',
  EventTarget: 'hi',
  importScripts: 'hi',
  Object: 'hi',
  origin: 'hi',
  every: 'hi',
};

// A program may declare at its top any name the browser gives: the bridge reads none of them, and a Worker
// sees the same of where it runs as without it.
test("pages and blob Workers that declare a global's name at their top have the project's WebSocket, as in Node", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const node = await previewShadowedInNode(browser);
  // Without rifty each opens its socket and runs.
  expect(node).toMatchObject({
    page: { ...pages, every: 'hi' },
    classic: { ...workers, functionURL: 'function', functionURLToo: 'function' },
    module: workers,
    shared,
  });
  // A classic Worker's top-level `function URL` replaces the browser's before the bridge is there: said.
  const said: string[] = [];
  page.on('console', (message) => {
    if (message.text().startsWith('[rifty] WebSocket: sockets')) said.push(message.text());
  });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-preview-shadowed',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(previewShadowedFiles))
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
    expect(rifty).toEqual(node);
    await expect
      .poll(() => said)
      .toEqual(
        Array(2).fill(
          '[rifty] WebSocket: sockets may miss the project: the program has its own URL',
        ),
      );
  } finally {
    await closeOwner(page);
  }
});
