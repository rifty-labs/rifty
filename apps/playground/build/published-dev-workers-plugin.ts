/**
 * The browser-unit and no-COI lanes' Workers: the published graphs (`buildPublishedWorkerGraphs`, as in
 * `packages/workbench/dist/assets`), built from this tree's sources when the server starts: an edit
 * later (`--ui`, a server kept) needs a restart.
 *
 * Why: from sources a page's Workers ask for thousands of modules at once, and Chromium refuses
 * them (`net::ERR_INSUFFICIENT_RESOURCES`, #1904).
 *
 * Only `workbench-vite-host-assets.ts` gets them; imported as `…host-assets.ts?source` it keeps
 * Vite's module by module Workers (`sourceWorkerAssets` in `tests/browser-unit/fixtures.ts`).
 *
 * The no-COI toolchain Worker: its source URL answers with the built one, started as a Worker or
 * imported by a test's own, served from under the source's directory (a test's service worker scope).
 * Only `?source` runs it from sources.
 */
import { readFile } from 'node:fs/promises';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Connect, Plugin } from 'vite';
import type * as WorkbenchAssets from '../../../tools/publishing/build-workbench-assets.mjs';
import { WORKER_SOURCE_TO_ENTRY } from './workbench-workers-plugin.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const HOST_ASSETS = resolve(HERE, '../src/browser-unit/workbench-vite-host-assets.ts');
const BUILDER_URL = pathToFileURL(
  resolve(REPO_ROOT, 'tools/publishing/build-workbench-assets.mjs'),
).href;
const NO_COI_WORKER = `/@fs${resolve(REPO_ROOT, 'packages/workbench/src/workers/no-coi-toolchain-worker.ts')}`;
const BASE = '/published-workers/';
const NO_COI_BASE = dirname(NO_COI_WORKER) + BASE;
const VIRTUAL_PREFIX = '\0rifty-published-worker:';

export function publishedDevWorkersPlugin(): Plugin {
  const files = new Map<string, Uint8Array>();
  let entryOutputs: Readonly<Record<string, string>> = {};
  return {
    name: 'rifty:published-dev-workers',
    apply: 'serve',
    enforce: 'pre',
    async configureServer(server) {
      const { buildPublishedWorkerGraphs } = (await import(BUILDER_URL)) as typeof WorkbenchAssets;
      const [coi, noCoi] = await buildPublishedWorkerGraphs().catch((cause: unknown) => {
        throw new Error(`The published Workers did not build: ${String(cause)}`, {
          cause,
        });
      });
      entryOutputs = coi.entryOutputs;
      for (const { workerResult } of [coi, noCoi])
        for (const { path, contents } of workerResult.outputFiles)
          files.set(basename(path), contents);
      for (const [name, source] of Object.entries(coi.wasmSources))
        files.set(name, await readFile(source));
      server.middlewares.use((request, response, next) => {
        const [path, query] = request.url?.split('?') ?? [];
        // Vite adds `import` to the query of an import it cannot analyse.
        if (path !== NO_COI_WORKER || new URLSearchParams(query).has('source')) return next();
        response.writeHead(302, {
          Location: NO_COI_BASE + noCoi.entryOutputs['no-coi-toolchain-worker'],
        });
        response.end();
      });
      const serve: Connect.NextHandleFunction = (request, response) => {
        const name = new URL(request.url ?? '/', 'http://localhost').pathname.slice(1);
        const body = files.get(name);
        response.statusCode = body === undefined ? 404 : 200;
        for (const [header, value] of Object.entries(server.config.server.headers ?? {}))
          if (value !== undefined) response.setHeader(header, value);
        response.setHeader(
          'Content-Type',
          name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
        );
        response.end(body);
      };
      server.middlewares.use(BASE, serve);
      server.middlewares.use(NO_COI_BASE, serve);
    },
    async resolveId(source, importer, options) {
      const [file, query] = importer?.split('?') ?? [];
      if (file !== HOST_ASSETS || query === 'source' || !source.endsWith('?worker&url'))
        return null;
      const resolved = await this.resolve(source.slice(0, source.indexOf('?')), importer, {
        ...options,
        skipSelf: true,
      });
      const entry = WORKER_SOURCE_TO_ENTRY[relative(REPO_ROOT, resolved?.id ?? '')];
      const output = entryOutputs[entry ?? ''];
      if (output === undefined) throw new Error(`Not a published Worker: ${source}`);
      return VIRTUAL_PREFIX + output;
    },
    load(id) {
      if (!id.startsWith(VIRTUAL_PREFIX)) return null;
      return `export default ${JSON.stringify(BASE + id.slice(VIRTUAL_PREFIX.length))};`;
    },
  };
}
