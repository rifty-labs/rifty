import { expect, test } from '@playwright/test';
import { ownHttps } from '../fixtures/own-https.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

// COI Workbench terminal and preview; the no-COI twin: tests/no-coi/no-coi-own-https.spec.ts.
test('HTTPS inside a project: clients of another process as in Node, Vite with `server.https` in the preview', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { files, output, dev } = ownHttps('bu-own-https');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'own-https',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const run = await execLine(page, 'timeout 60 node main.mjs | cat');
    expect.soft(run.out.replaceAll('\r\n', '\n')).toBe(output);
    const asked = await execLine(page, 'timeout 60 node dev.mjs | cat');
    expect.soft(asked.out.replaceAll('\r\n', '\n')).toBe(dev);

    const says = await page.evaluate(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      let said = '';
      const up = new Promise<string>((resolve) =>
        terminal.attach((chunk: string) => {
          said += chunk;
          if (said.includes('https://localhost:') || /rror/.test(said)) resolve(said);
        }),
      );
      terminal.run('npx vite');
      return up;
    }, sealedWorkbenchFixtureUrl);
    expect(says).toContain('https://localhost:');
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.src = '/preview/5199/';
      document.body.append(frame);
    });
    const text = page.frameLocator('iframe[src="/preview/5199/"]').locator('#app');
    await expect(text).toHaveText('first', { timeout: 30_000 });
    // Its hot update comes over a WebSocket of the same server, and the page is heard there.
    await expect(page.frameLocator('iframe[src="/preview/5199/"]').locator('#told')).toHaveText(
      'hello, too',
      { timeout: 30_000 },
    );
    await writeOwnerFile(page, '/scratch/text.js', "export const text = 'second';\n");
    await expect(text).toHaveText('second', { timeout: 30_000 });
    // A page that names the server by `https:` and `wss:` finds it: it has TLS.
    const body = page.frameLocator('iframe[src="/preview/5199/"]').locator('body');
    const opened = body.evaluate(
      () =>
        new Promise((resolve) => {
          const socket = new WebSocket('wss://localhost:5199/', 'vite-ping');
          socket.onopen = () => resolve('open');
          socket.onerror = () => resolve('error');
        }),
    );
    expect(await opened).toBe('open');
    await body.evaluate(() => {
      const link = document.createElement('a');
      link.href = 'https://localhost:5199/?again';
      document.body.append(link);
      link.click();
    });
    await expect.poll(() => body.evaluate(() => location.search).catch(() => '')).toBe('?again');
    await expect(text).toHaveText('second', { timeout: 30_000 });
  } finally {
    await closeOwner(page);
  }
});
