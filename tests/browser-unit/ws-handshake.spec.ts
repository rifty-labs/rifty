import { expect, test } from '@playwright/test';
import { wsHandshake } from '../fixtures/ws-handshake.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-ws-handshake.spec.ts.
test('ws, socket.io and graphql-ws: headers, cookies and refusals of a handshake, as in Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'ws-handshake',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(wsHandshake.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const mode of ['own', 'other'] as const) {
      const run = await execLine(page, `node main.mjs ${mode}`);
      expect.soft(run.out.replaceAll('\r\n', '\n'), mode).toBe(wsHandshake.expected);
      expect.soft(run.exit, mode).toBe(0);
    }
    for (const [mode, [out, exit]] of Object.entries(wsHandshake.errors)) {
      const run = await execLine(page, `node errors.cjs ${mode} 2>errors.txt`);
      expect.soft([run.out.replaceAll('\r\n', '\n'), run.exit], mode).toEqual([out, exit]);
    }
  } finally {
    await closeOwner(page);
  }
});
