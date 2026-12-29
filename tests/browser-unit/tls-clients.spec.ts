import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { serveRegistry, serveYarnPackument, tlsClients } from '../fixtures/tls-clients.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-tls-clients.spec.ts.
test('request with strictSSL and yarn 1 take an https answer as in Node', async ({ page }) => {
  test.setTimeout(240_000);
  await serveRegistry(page);
  await serveYarnPackument(page);
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'tls-clients',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/npm.bin',
    npmImageMode: 'fallback',
  });
  try {
    for (const [path, body] of Object.entries(tlsClients.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const { request, pinned, unhandled, yarn, npx, installed } = tlsClients;
    const run = async (line: string) => {
      const { exit, out } = await execLine(page, line);
      expect.soft(exit, `${line}\n${out}`).toBe(0);
      return out.replaceAll('\r\n', '\n');
    };
    await run('npm install');
    expect.soft(await run(request.line)).toBe(request.output);
    expect.soft(await run(pinned.line)).toBe(pinned.output);
    const ended = await execLine(page, unhandled.line);
    expect.soft([ended.exit, ended.out]).toEqual([1, expect.stringContaining(unhandled.gap)]);
    for (const install of [yarn, npx]) {
      await run(install);
      for (const [line, output] of Object.entries(installed))
        expect.soft(await run(line), `${install}: ${line}`).toBe(output);
    }
  } finally {
    await closeOwner(page);
  }
});
