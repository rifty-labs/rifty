import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { headersServer, outsideHeaders, warned } from '../fixtures/outside-headers.ts';
import { outsideOrigin } from '../outside-origin.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-outside-headers.spec.ts.
test('a request to a host outside goes out with whatever headers its program set', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { files, outputs } = outsideHeaders('bu-outside-headers', ['proxies', 'clients', 'jsdom']);
  const { server, hosts } = headersServer();
  await once(server.listen(0), 'listening');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'outside-headers',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const { port } = server.address() as AddressInfo;
    const target = outsideOrigin(`http://localhost:${port}`);
    for (const { name, output, told } of outputs) {
      const run = await execLine(page, `node ${name}.mjs ${target} 2> err.txt`);
      const errors = (await execLine(page, 'cat err.txt')).out;
      expect.soft(run.out.replaceAll('\r\n', '\n'), `${name}: ${errors}`).toBe(output);
      expect.soft(run.exit, errors).toBe(0);
      expect.soft(warned(errors), errors).toEqual(told);
    }
    expect([...hosts]).toEqual([new URL(target).host]);
  } finally {
    await closeOwner(page);
    server.closeAllConnections();
    server.close();
  }
});
