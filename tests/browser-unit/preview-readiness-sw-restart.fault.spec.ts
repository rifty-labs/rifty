/**
 * C16 — `project.run().ready` against the program's own answer when, between the control proof and
 * the routed probe, the SW thread restarts (same controller, new transport token) or another SW
 * takes control (`controllerchange`).
 * Real SW, real bridge, real guest `node:http`; the only seam is the moment: Chromium's CDP
 * `ServiceWorker.stopAllWorkers`, or a registration of the same SW under a new URL, runs right
 * before the probe's `fetch`, which then runs as is.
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
  readonly sw: 'restart' | 'replace' | null;
}

const cases: readonly Case[] = [
  { port: 4461, status: 503, marker: 'bridge', sw: 'restart' },
  { port: 4462, status: 503, marker: null, sw: 'restart' },
  { port: 4463, status: 503, marker: 'bridge', sw: null },
  { port: 4464, status: 502, marker: 'bridge', sw: 'restart' },
  { port: 4465, status: 500, marker: 'bridge', sw: 'restart' },
  { port: 4466, status: 200, marker: null, sw: 'restart' },
  { port: 4467, status: 200, marker: null, sw: 'replace' },
  { port: 4468, status: 503, marker: 'bridge', sw: 'replace' },
];

test('[fault: provenance-lie] SW restarted or replaced before the routed probe: the program answer is ready for any status and guest marker', async ({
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
          __riftyArmed?: { readonly port: number; readonly sw: 'restart' | 'replace' };
        };
        const nativeFetch = window.fetch;
        const moments: string[] = [];
        const replaceServiceWorker = async (url: string) => {
          const changed = new Promise((resolve) =>
            navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }),
          );
          await navigator.serviceWorker.register(url, { scope: '/' });
          await changed;
        };
        // One SW restart or replacement before the first page fetch of the case's preview route.
        window.fetch = async function (this: unknown, input, init) {
          const url = input instanceof Request ? input.url : String(input);
          const armed = w.__riftyArmed;
          if (
            armed !== undefined &&
            new URL(url, location.href).pathname === `/preview/${armed.port}/`
          ) {
            w.__riftyArmed = undefined;
            const before = navigator.serviceWorker.controller;
            if (armed.sw === 'restart') await w.__riftyStopServiceWorker();
            else await replaceServiceWorker(`/sw.js?replaced=${armed.port}`);
            moments.push(
              `${armed.port}:${navigator.serviceWorker.controller === before ? 'same' : 'new'}`,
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
              if (c.sw !== null) w.__riftyArmed = { port: c.port, sw: c.sw };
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
              w.__riftyArmed = undefined;
              await fixture.closeSealedWorkbenchFixture();
            }
          }
        } finally {
          window.fetch = nativeFetch;
        }
        return { out, moments };
      },
      { fixtureUrl: sealedWorkbenchFixtureUrl, cases },
    );

    // Every moment came: a restart keeps the controller (only the token is new), a replacement does not.
    expect(results.moments).toEqual(
      cases
        .filter((c) => c.sw !== null)
        .map((c) => `${String(c.port)}:${c.sw === 'restart' ? 'same' : 'new'}`),
    );
    const row = (c: Case, outcome: string) =>
      `${String(c.status)} marker=${String(c.marker)} sw=${String(c.sw)}: ${outcome}`;
    expect(results.out.map(({ outcome }, i) => row(cases[i]!, outcome))).toEqual(
      cases.map((c) => row(c, `ready /preview/${String(c.port)}/`)),
    );
  } finally {
    await closeOwner(page);
  }
});
