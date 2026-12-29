import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { localhostDot } from '../fixtures/localhost-dot.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

// COI Workbench terminal and preview; the no-COI twin: tests/no-coi/no-coi-localhost-dot.spec.ts.
test('`localhost.` is the project, to a program and to a page of the preview', async ({ page }) => {
  test.setTimeout(90_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'localhost-dot',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(localhostDot.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const run = await execLine(page, 'node --no-warnings main.cjs');
    const out = stripVTControlCharacters(run.out).replaceAll('\r\n', '\n');
    expect([out, run.exit]).toEqual([localhostDot.out, 0]);

    const heard = await page.evaluate(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      let lines = '';
      const up = new Promise<void>((resolve) =>
        terminal.attach((chunk: string) => {
          lines += chunk;
          if (lines.includes('fetch localhost.')) resolve();
        }),
      );
      terminal.run('node main.cjs stay');
      await up;
      const frame = document.createElement('iframe');
      frame.src = '/preview/3419/';
      const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
      document.body.append(frame);
      await loaded;
      const { WebSocket } = frame.contentWindow as Window & typeof globalThis;
      const ask = (host: string) =>
        new Promise((resolve) => {
          const ws = new WebSocket(`ws://${host}:3419/`);
          ws.onmessage = ({ data }) => resolve(data);
          ws.onclose = ({ code }) => resolve(code);
        });
      const hosts = ['localhost.', '[::]', 'localhost.rifty.invalid'];
      return Promise.all(hosts.map(ask));
    }, sealedWorkbenchFixtureUrl);
    expect(heard).toEqual(['localhost.:3419', '[::]:3419', 1006]);
  } finally {
    await closeOwner(page);
  }
});
