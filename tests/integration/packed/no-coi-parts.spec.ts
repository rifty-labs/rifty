import { spawnSync } from 'node:child_process';
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';

/**
 * The no-COI parts as published (`dist/internal/…`, a tsup graph of their own; ADR-0622 2026-12-28)
 * run: a host on the packed tarballs (`fixtures/no-coi-parts-host`, in the frontend-build consumer's
 * `node_modules`) composes its Worker and service worker from them, bundles with its own Vite and
 * opens it without COOP/COEP. The other lanes resolve the same specifiers to sources.
 */
const consumer = process.env.RIFTY_FRONTEND_BUILD_CONSUMER;
if (consumer === undefined)
  throw new Error(
    'RIFTY_FRONTEND_BUILD_CONSUMER: the installed consumer (workbench-packed-consumer.mjs)',
  );
const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const host = join(consumer, 'parts-host');

test('a Worker and a service worker composed from the packed parts install a package, run a program, its child and a project command', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await cp(resolve(repoRoot, 'tests/integration/fixtures/no-coi-parts-host'), host, {
    recursive: true,
  });
  for (const part of ['program', 'child'])
    await copyFile(
      resolve(repoRoot, `tests/no-coi/fixtures/no-coi-frontend-build-${part}.ts`),
      join(host, `src/${part}.ts`),
    );
  const built = spawnSync(resolve(consumer, 'node_modules/.bin/vite'), ['build'], {
    cwd: host,
    encoding: 'utf8',
  });
  expect(built.status, `${built.stdout}${built.stderr}`).toBe(0);

  const registry = join(host, 'dist/npm-registry');
  await mkdir(join(registry, 'tarballs'), { recursive: true });
  const fixtures = resolve(repoRoot, 'tests/integration/fixtures/registry');
  await copyFile(join(fixtures, 'ms-2.0.0.tgz'), join(registry, 'tarballs/ms-2.0.0.tgz'));

  const { preview } = await import(
    pathToFileURL(resolve(consumer, 'node_modules/vite/dist/node/index.js')).href
  );
  const server = await preview({ root: host, preview: { host: '127.0.0.1', port: 0 } });
  try {
    const { port } = server.httpServer.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const manifest = JSON.parse(await readFile(join(fixtures, 'ms-2.0.0.json'), 'utf8'));
    manifest.dist.tarball = `${origin}/npm-registry/tarballs/ms-2.0.0.tgz`;
    await writeFile(
      join(registry, 'ms'),
      JSON.stringify({
        name: 'ms',
        'dist-tags': { latest: '2.0.0' },
        versions: { '2.0.0': manifest },
      }),
    );
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin);
    const run = (query: string) =>
      page.evaluate(
        (query) =>
          (globalThis as unknown as { parts(query: string): Promise<unknown> }).parts(query),
        query,
      );
    const ran = {
      crossOriginIsolated: false,
      exitCode: 0,
      seen: { own: 1000, child: '2000', code: 0 },
      preview: [503, true],
    };
    expect(await run('')).toEqual({
      ...ran,
      command: {
        status: 'failed',
        exitCode: null,
        stdout: '',
        error:
          "Not implemented: sandbox.project.run (the shell is not in this sandbox: add the 'shell' capability)",
      },
    });
    expect(await run('?shell')).toEqual({
      ...ran,
      command: { status: 'exited', exitCode: 0, stdout: '3000\n', error: undefined },
    });
    expect(errors).toEqual([]);
  } finally {
    await server.close();
  }
});
