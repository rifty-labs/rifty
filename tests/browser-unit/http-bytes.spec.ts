import { expect, test } from '@playwright/test';
import { httpBytes } from '../fixtures/http-bytes.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-http-bytes.spec.ts.
test('Express and Fastify answer on a path, over pipes and behind a net.Server as in Node', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'http-bytes',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(httpBytes.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const run = await execLine(page, 'timeout 60 node main.mjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(httpBytes.output);
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
