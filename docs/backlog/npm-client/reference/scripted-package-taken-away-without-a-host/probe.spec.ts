// Probe, not a lane row (it would pin the gap). Copy to tests/browser-unit/, run
// `PROBE_OUT=<file> pnpm exec playwright test --config playwright.browser-unit.config.ts <it>`: a Workbench, its terminal
// types `npm install` (the script runs), package.json gets a description, the project is closed and opened again.
// `PACKAGES=sharp@0.34.3,... RIFTY_REGISTRY=live`: packages of the npm registry, as optional ones, in place of the probe's
// own `zz-scripted`; a line for each and how many were there, then gone, in `<PROBE_OUT>.txt`.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { type Page, expect, test } from '@playwright/test';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

const NAME = 'zz-scripted';
const ARCHIVE = `/${NAME}/-/${NAME}-1.0.0.tgz`;
const manifest = {
  ...{ name: NAME, version: '1.0.0' },
  scripts: { postinstall: 'echo ran >> "$INIT_CWD/ran"' },
};
const body = new TextEncoder().encode(JSON.stringify(manifest));
const archive = gzipSync(
  concat(buildHeader('package/package.json', body.length), padToBlock(body), TAR_TRAILER),
);
const dist = {
  tarball: `https://registry.npmjs.org${ARCHIVE}`,
  integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
};

async function seen(page: Page, field: string, name: string, version: string) {
  await gotoHarness(page);
  const files = {
    '/index.html': '<h1>opened</h1>',
    '/package.json': JSON.stringify({
      ...{ name: 'app', version: '1.0.0', [field]: { [name]: version } },
    }),
    ...registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
  };
  return await page.evaluate(
    async ({ files, name }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl: '/npm-registry' },
        storage: { persistence: 'ephemeral' },
      });
      try {
        const definition = projects.vite({ id: 'scripted', viteVersion: '7.3.6', files });
        let session = await workbench.openProject(definition);
        const state = async () => {
          const { disposition, issues } = workbench.health.snapshot();
          const isThere = await session.files
            .readFile(`/node_modules/${name}/package.json`)
            .then(Boolean, () => false);
          const ran = await session.files.readFile('/ran').then(
            ({ bytes }) => new TextDecoder().decode(bytes).trim().split('\n').length,
            () => 0,
          );
          return { isThere, ran, disposition, said: issues.map(({ summary }) => summary) };
        };
        const terminal = session.terminals.open();
        let output = '';
        const detach = terminal.attach((chunk) => {
          output += chunk;
        });
        const exit = await terminal.run('npm install').exited;
        detach();
        await terminal.close();
        const installed = { exit: exit.code, ...(await state()) };
        const { bytes, version } = await session.files.readFile('/package.json');
        const edited = { ...JSON.parse(new TextDecoder().decode(bytes)), description: 'edited' };
        await session.files.writeFile(
          '/package.json',
          new TextEncoder().encode(JSON.stringify(edited)),
          { expectedVersion: version },
        );
        await session.close();
        session = await workbench.openProject(definition);
        return { installed, reopened: await state(), output: output.slice(-1500) };
      } finally {
        await workbench.close();
      }
    },
    { files, name },
  );
}

test('what an open leaves of a package whose script has run', async ({ page }) => {
  const real = process.env.PACKAGES?.split(',') ?? [];
  const asked = real.length > 0 ? real.map((id) => ['optionalDependencies', id]) : [];
  if (real.length === 0)
    for (const field of ['optionalDependencies', 'dependencies'])
      asked.push([field, `${NAME}@1.0.0`]);
  test.setTimeout(asked.length * 300_000);
  await page.context().route(`**/npm-registry/${NAME}**`, (route) =>
    new URL(route.request().url()).pathname.endsWith('.tgz')
      ? route.fulfill({ body: archive })
      : route.fulfill({
          json: {
            ...{ name: NAME, 'dist-tags': { latest: '1.0.0' } },
            versions: { '1.0.0': { ...manifest, dist } },
          },
        }),
  );
  const console: string[] = [];
  page.on('console', (message) => void console.push(message.text()));
  const out: Record<string, unknown> = {};
  const lines: string[] = [];
  let gone = 0;
  for (const [field, id] of asked) {
    console.length = 0;
    const at = id!.lastIndexOf('@');
    const name = id!.slice(0, at);
    const row = await seen(page, field!, name, id!.slice(at + 1));
    const named = console.filter((line) => line.includes(name));
    out[`${id}, ${field}`] = { ...row, console: named };
    writeFileSync(process.env.PROBE_OUT!, `${JSON.stringify(out, null, 2)}\n`);
    const { installed, reopened } = row;
    if (installed.isThere && !reopened.isThere) gone++;
    const is = (isThere: boolean) => (isThere ? 'there' : 'absent');
    const told = named.filter((line) => !line.includes('npm: skipped optional')).length;
    lines.push(
      `${id} | after npm install: ${is(installed.isThere)} | opened again: ${is(reopened.isThere)}, ${reopened.disposition}, said ${reopened.said.length}, console lines with its name, skipped platform packages aside: ${told}`,
    );
    const total = `there, then gone: ${gone} of ${lines.length}`;
    writeFileSync(`${process.env.PROBE_OUT}.txt`, `${[...lines, total].join('\n')}\n`);
  }
  expect(Object.keys(out)).toHaveLength(asked.length);
});
