import { writeFileSync } from 'node:fs';
// Probe, not a lane row (it would pin the gap). Copy to tests/browser-unit/, run
// `PROBE_OUT=<file> pnpm exec playwright test --config playwright.browser-unit.config.ts terminal.spec.ts`: the Workbench
// terminal (COI), `npm install` of a project whose optional `file:` directory `local` needs `@acme/closed` from a registry
// that sends no CORS headers, beside an optional `@priv/secret` that the registry proxy refuses while `.npmrc` has a key.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

test('optional directory that needs a package of a registry without CORS, terminal', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const asked: string[] = [];
  // No access-control-allow-origin: the browser does not let the page read it.
  const closed = createServer((request, response) => {
    asked.push(`${request.method} ${decodeURIComponent(request.url!)}`);
    response.writeHead(404).end('{}');
  });
  await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done));
  const port = (closed.address() as AddressInfo).port;
  const proxied: string[] = [];
  await page.context().route('**/npm-registry/**', (route) => {
    proxied.push(decodeURIComponent(new URL(route.request().url()).pathname));
    return route.fulfill({ status: 404, body: '{}' });
  });
  const consoleLines: string[] = [];
  const note = (where: string) => (message: { type(): string; text(): string }) =>
    void consoleLines.push(`${where} ${message.type()}: ${message.text()}`);
  page.on('console', note('page'));
  page.on('worker', (worker) => worker.on('console', note('worker')));
  const files = {
    'package.json': JSON.stringify({
      name: 'app',
      version: '1.0.0',
      optionalDependencies: { local: 'file:./local', '@priv/secret': '1.0.0' },
    }),
    'local/package.json': JSON.stringify({
      name: 'local',
      version: '1.0.0',
      dependencies: { '@acme/closed': '1.0.0' },
    }),
    '.npmrc': `@acme:registry=http://127.0.0.1:${port}/\n//registry.npmjs.org/:_authToken=npm_S3cret\n`,
  };
  try {
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'optional-unreachable',
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    await page.evaluate(
      async ({ url, files }) => {
        const f = await import(/* @vite-ignore */ url);
        for (const [name, text] of Object.entries(files))
          await f.writeProjectText(`/scratch/${name}`, text);
      },
      { url: sealedWorkbenchFixtureUrl, files },
    );
    const results: unknown[] = [];
    for (const line of [
      'npm install',
      'ls node_modules node_modules/@acme',
      'npm install ./local',
      'ls node_modules node_modules/@acme',
    ])
      results.push({ line, ...(await execLine(page, line)) });
    const out = { page: page.url(), results, consoleLines, registryWithoutCors: asked, proxied };
    writeFileSync(process.env.PROBE_OUT!, `${JSON.stringify(out, null, 2)}\n`);
  } finally {
    await closeOwner(page);
    closed.closeAllConnections();
    closed.close();
  }
});
