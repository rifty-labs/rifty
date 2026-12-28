import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import {
  OUTSIDE,
  PROJECT,
  notNodes,
  outsideTable,
  requestFiles,
} from '../fixtures/http-requests.ts';
import { outsideOrigin } from '../outside-origin.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PORT = 4753;

test("a request of node:http is Node's to a server of the project, and refuses outside what a browser would change", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const far = await outsideTable();
  await once(far.listen(0), 'listening');
  const own = `http://localhost:${(far.address() as AddressInfo).port}`;
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-http-requests',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(requestFiles))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    for (const mode of ['own', 'other']) {
      const { out } = await execLine(page, `node table.mjs ${mode} | cat`);
      expect.soft(await notNodes(out, mode), mode).toEqual(PROJECT);
    }
    const { out } = await execLine(page, `node table.mjs ${outsideOrigin(own)} | cat`);
    expect.soft(await notNodes(out, own), 'outside').toEqual(OUTSIDE);
    // The preview's request is the browser's, as before.
    const seen = await page.evaluate(
      async ([url, port]) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        const up = new Promise<void>((resolve) =>
          terminal.attach((chunk: string) => /^up/m.test(chunk) && resolve()),
        );
        terminal.run(`node server.mjs serve ${port}`);
        await up;
        const headers = { 'x-CaSe': 'V' };
        const init = { method: 'POST', body: 'body', headers };
        const answer = await fetch(`/preview/${port}/a/../b?q='x'#c`, init);
        const raw = await fetch(`/preview/${port + 1}/early`);
        return [raw.status, answer.status, ...(await answer.text()).split(' ~ ')];
      },
      [sealedWorkbenchFixtureUrl, PORT] as const,
    );
    const [raw, status, method, target, headers = '', body] = seen.map(String);
    const given = headers.split('|').filter((line) => /^(content|x)-/i.test(line));
    expect
      .soft([raw, status, method, target, ...given, body])
      .toEqual([
        '502',
        '200',
        'POST',
        '/b?q=%27x%27',
        'content-length=4',
        'content-type=text/plain;charset=UTF-8',
        'x-case=V',
        'body',
      ]);
  } finally {
    await closeOwner(page);
    far.closeAllConnections();
    far.close();
  }
});
