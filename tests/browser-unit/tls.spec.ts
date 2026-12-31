import { expect, test } from '@playwright/test';
import { tlsPrograms } from '../fixtures/tls.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-tls.spec.ts.
test('two processes speak TLS as in Node: names, certificates, sessions, 5 MiB, a kill', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const files: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('node-crypto.wasm')) files.push(request.url());
  });
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'tls', template: 'hidden-empty', persistence: 'ephemeral' });
  try {
    for (const [path, body] of Object.entries(tlsPrograms.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    await execLine(page, 'npm install');
    const run = async (file: string) => {
      const { out, exit } = await execLine(page, `timeout 60 node ${file} | cat`);
      return { out: out.replaceAll('\r\n', '\n'), exit };
    };
    // 1 MB for whoever makes a key or a connection, and for nobody else.
    expect(await run('idle.cjs')).toEqual({ out: tlsPrograms.idle, exit: 0 });
    expect(files).toEqual([]);
    expect(await run('main.mjs')).toEqual({ out: tlsPrograms.output, exit: 0 });
    expect(files).not.toEqual([]);
    expect(await run('refusals.mjs')).toEqual({ out: tlsPrograms.refusals, exit: 0 });
  } finally {
    await closeOwner(page);
  }
});
