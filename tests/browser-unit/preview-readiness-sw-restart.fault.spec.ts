/**
 * C16 — `project.run().ready` against the program's own answer when the SW thread restarts
 * between the control proof and the routed probe (same controller, new transport token).
 * Real SW, real bridge, real guest `node:http`; the only seam is the moment: Chromium's CDP
 * `ServiceWorker.stopAllWorkers` runs right before the probe's `fetch`, which then runs as is.
 * A program's answer is ready whatever its status or its own `x-rifty-preview-error`.
 * [fault: provenance-lie]
 */
import { expect, test } from '@playwright/test';
import { closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import { stopServiceWorker } from './fixtures/page-address.ts';

interface Case {
  readonly port: number;
  readonly status: number;
  readonly marker: string | null;
  readonly restart: boolean;
}

const cases: readonly Case[] = [
  { port: 4461, status: 503, marker: 'bridge', restart: true },
  { port: 4462, status: 503, marker: null, restart: true },
  { port: 4463, status: 503, marker: 'bridge', restart: false },
  { port: 4464, status: 502, marker: 'bridge', restart: true },
  { port: 4465, status: 500, marker: 'bridge', restart: true },
  { port: 4466, status: 200, marker: null, restart: true },
];

test('[fault: provenance-lie] SW thread restart before the routed probe: the program answer is ready for any status and guest marker', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await page.exposeFunction('__riftyStopServiceWorker', () => stopServiceWorker(page));

  try {
    const results = await page.evaluate(
      async ({ fixtureUrl, cases }) => {
        const fixture = await import(/* @vite-ignore */ fixtureUrl);
        const w = window as unknown as {
          __riftyStopServiceWorker(): Promise<void>;
          __riftyArmedPort?: number;
        };
        const nativeFetch = window.fetch;
        const stops: string[] = [];
        // Arms one SW stop before the first page fetch of the case's preview route.
        window.fetch = async function (this: unknown, input, init) {
          const url = input instanceof Request ? input.url : String(input);
          const armed = w.__riftyArmedPort;
          if (
            armed !== undefined &&
            new URL(url, location.href).pathname === `/preview/${armed}/`
          ) {
            w.__riftyArmedPort = undefined;
            const before = navigator.serviceWorker.controller;
            await w.__riftyStopServiceWorker();
            stops.push(
              `${armed}:${navigator.serviceWorker.controller === before ? 'same' : 'new'}`,
            );
          }
          return Reflect.apply(nativeFetch, this ?? window, [input, init]) as Promise<Response>;
        };

        const out: { port: number; outcome: string }[] = [];
        try {
          for (const c of cases) {
            const headers: Record<string, string> = { 'content-type': 'text/plain' };
            if (c.marker !== null) headers['x-rifty-preview-error'] = c.marker;
            await fixture.openSealedWorkbenchFixture({
              workspaceId: `bu-c16-${String(c.port)}`,
              plan: {
                kind: 'node-server',
                id: 'scratch',
                starterId: `bu-c16-${String(c.port)}`,
                templateId: `browser-unit:c16-${String(c.port)}`,
                files: {
                  '/package.json': JSON.stringify({ name: 'c16-guest', type: 'module' }),
                  '/server.js': [
                    "import { createServer } from 'node:http';",
                    'createServer((_req, res) => {',
                    `  res.writeHead(${String(c.status)}, ${JSON.stringify(headers)});`,
                    "  res.end('program answer');",
                    `}).listen(${String(c.port)});`,
                  ].join('\n'),
                },
                firstMaterialization: { kind: 'install' },
                entryPath: '/server.js',
                port: c.port,
              },
            });
            try {
              if (c.restart) w.__riftyArmedPort = c.port;
              const outcome = await fixture
                .currentProject()
                .run()
                .ready.then(
                  (handle: { url: string }) => `ready ${handle.url}`,
                  (error: unknown) =>
                    `rejected: ${error instanceof Error ? error.message : String(error)}`,
                );
              out.push({ port: c.port, outcome });
            } finally {
              w.__riftyArmedPort = undefined;
              await fixture.closeSealedWorkbenchFixture();
            }
          }
        } finally {
          window.fetch = nativeFetch;
        }
        return { out, stops };
      },
      { fixtureUrl: sealedWorkbenchFixtureUrl, cases },
    );

    // Every armed stop ran, under the same controller: the case is the token rotation, not a new SW.
    expect(results.stops).toEqual(
      cases.filter((c) => c.restart).map((c) => `${String(c.port)}:same`),
    );
    const row = (c: Case, outcome: string) =>
      `${String(c.status)} marker=${String(c.marker)} restart=${String(c.restart)}: ${outcome}`;
    expect(results.out.map(({ outcome }, i) => row(cases[i]!, outcome))).toEqual(
      cases.map((c) => row(c, `ready /preview/${String(c.port)}/`)),
    );
  } finally {
    await closeOwner(page);
  }
});
