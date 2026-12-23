import { expect, test } from '@playwright/test';
import { loopbackClients } from '../fixtures/loopback-clients.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal: SDKs call the project's own servers with `fetch` (ADR-0633).
test('openai, anthropic, ai, trpc, mcp and undici reach servers of the project as in Node', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'fetch-loopback',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(loopbackClients.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const mode of ['own', 'other'] as const) {
      const run = await execLine(page, `node main.mjs ${mode}`);
      expect(run.out.replaceAll('\r\n', '\n')).toBe(loopbackClients.node[mode]);
      expect(run.exit).toBe(0);
    }
  } finally {
    await closeOwner(page);
  }
});
