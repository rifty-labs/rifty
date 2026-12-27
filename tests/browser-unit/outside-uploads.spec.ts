import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { outsideUploads, uploadServer } from '../fixtures/outside-uploads.ts';
import { outsideOrigin } from '../outside-origin.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-outside-uploads.spec.ts.
test('http.request sends a body to an HTTP/1.1 host outside', async ({ page }) => {
  const { server, seen } = uploadServer();
  await once(server.listen(0), 'listening');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'outside-uploads',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(outsideUploads.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const { port } = server.address() as AddressInfo;
    const run = await execLine(page, `node main.mjs ${outsideOrigin(`http://localhost:${port}`)}`);
    expect(run.out.replaceAll('\r\n', '\n')).toBe(outsideUploads.output);
    expect(run.exit).toBe(0);
    expect(seen).not.toContain('/never');
  } finally {
    await closeOwner(page);
    server.closeAllConnections();
    server.close();
  }
});
