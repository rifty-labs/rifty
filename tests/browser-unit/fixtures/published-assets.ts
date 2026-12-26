import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Page, Route } from '@playwright/test';
import { buildPublishedWorkerGraphs } from '../../../tools/publishing/build-workbench-assets.mjs';

const BASE = '/published-assets/';

/**
 * The bytes `dist/assets` publishes (both graphs, as `pnpm build:libs`), served as they are: no Vite
 * transform between them and the Worker. `before` sees each request first and may answer it (true);
 * `coi: false` serves a host that sends no isolation headers.
 */
export async function servePublishedAssets(
  page: Page,
  before: (route: Route, name: string) => Promise<boolean> = async () => false,
  coi = true,
) {
  const [{ workerResult, entryOutputs, wasmSources }, noCoi] = await buildPublishedWorkerGraphs();
  const files = new Map<string, Uint8Array>();
  for (const file of [...workerResult.outputFiles, ...noCoi.workerResult.outputFiles])
    files.set(basename(file.path), file.contents);
  for (const [name, source] of Object.entries(wasmSources)) files.set(name, readFileSync(source));
  await page.context().route(`**${BASE}*`, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
    if (await before(route, name)) return;
    const body = files.get(name);
    if (body === undefined) return route.fulfill({ status: 404 });
    return route.fulfill({
      body: Buffer.from(body),
      contentType: name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
      headers: coi
        ? {
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
          }
        : {},
    });
  });
  return {
    workers: {
      owner: BASE + entryOutputs['owner-worker'],
      kernel: BASE + entryOutputs['kernel-worker'],
      node: BASE + entryOutputs['node-worker'],
      devServer: BASE + entryOutputs['dev-server-worker'],
      typescript: BASE + entryOutputs['typescript-worker'],
      noCoiToolchain: BASE + noCoi.entryOutputs['no-coi-toolchain-worker'],
    },
    wasm: { sqlite: `${BASE}sql-wasm.wasm` },
  };
}
