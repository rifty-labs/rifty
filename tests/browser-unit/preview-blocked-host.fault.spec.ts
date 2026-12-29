/**
 * Slice 1 acceptance proof (epic `fault-honest-sw-preview`, I1):
 * Real Vite 7.3.6 WITHOUT forced `allowedHosts` in rifty preview, plus a
 * natural (zero-injection) guest HTTP server returning 404 / 500 / spoofed 503.
 *
 * Note on scope: iframe warmup below exercises `runPreviewFrameWarmup` (the
 * core warmup state machine extracted from `PreviewPanel.tsx`) with the active
 * controller's proven SW `transportErrorToken`, rather than mounting the full
 * Solid `PreviewPanel` UI shell.
 *
 * Test 1 compares live real-Node Vite 7.3.6 against Chromium + rifty preview:
 *  1. Disallowed Host (`blocked.example:<port>`, injected on the page's word to its ear
 *     before `project.run().ready` because `synthesizePreviewUrl` always uses
 *     `localhost:<port>` and Browser Fetch forbids custom `Host`) -> `run.ready`
 *     resolves; the SW fetch's raw bytes and the real iframe navigation's 403
 *     (status, headers, decoded body) match the Node oracle.
 *  2. Allowed Host (`localhost:<port>`) -> 200 OK HTML document in iframe
 *     (accounting for ADR-0189 WebSocket bridge `<script>` injection in HTML).
 *  3. Natural (zero-injection) cross-realm loopback `http.request` with
 *     `Host: blocked.example:<port>` -> 403 verbatim parity with Node oracle.
 *  4. Revoked preview after close -> SW 503 stamped with the SW's proven
 *     per-SW-instance nonce, so warmup keeps polling (`probes > 1`) and stays
 *     `unreachable` without navigating to the 503.
 *
 * Test 2 (zero patching): a guest Node HTTP server answering
 * 404, 500, and unmarked/guest-spoofed 503 on `/` resolves `project.run().ready`,
 * transitions warmup to `live`, and the iframe navigation carries the guest's
 * status, `x-rifty-preview-error` and body text.
 *
 * Navigation bodies come from CDP `Network.getResponseBody`, which hands text
 * documents over decoded: BOM removal or charset transcoding can hide byte
 * differences there. Wire bytes: test 1's SW fetch `arrayBuffer()` and loopback
 * `rawBytes`.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { type Page, type Response as PlaywrightResponse, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';

interface OracleReply {
  readonly statusCode: number;
  readonly statusMessage: string;
  readonly contentType: string;
  readonly vary: string;
  readonly body: string;
  readonly rawBytes: Uint8Array;
}

interface CapturedNavigationResponse {
  readonly url: string;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string>>;
  /** UTF-8 of the body text Chromium decoded, not wire bytes. */
  readonly decodedBody: Uint8Array;
}

interface NavigationCaptureWindow {
  __riftyNavigationCaptured(href: string): Promise<void>;
}

interface SnapshotFile {
  readonly path: string;
  readonly encoding: string;
  readonly content: string;
}

interface BakedViteSnapshot {
  readonly nodeModules: {
    readonly directories?: readonly string[];
    readonly files: readonly SnapshotFile[];
  };
}

interface ViteDevServer {
  readonly httpServer: { address(): { readonly port: number } | string | null };
  listen(): Promise<unknown>;
  close(): Promise<void>;
}

async function freeLocalPort(): Promise<number> {
  // Stay below Linux's ephemeral range (32768-60999) per traps.md host-oracle-ephemeral-port.
  const base = 24_000 + ((process.pid * 37) % 4_000);
  for (let offset = 0; offset < 200; offset += 1) {
    const candidate = base + offset;
    const bound = await new Promise<boolean>((resolvePort) => {
      const probe = createTcpServer();
      probe.once('error', () => resolvePort(false));
      probe.listen(candidate, '127.0.0.1', () => {
        probe.close(() => resolvePort(true));
      });
    });
    if (bound) return candidate;
  }
  throw new Error('Could not find a free local port below 32768 for Node Vite oracle');
}

/** Counted from the page's ask, after commit; these documents load within ms of it. */
const NAVIGATION_SETTLE_MS = 10_000;

/**
 * Real Chromium navigation responses of `/preview/` frames. A frame removed after commit and
 * before its document finished loading gets neither `loadingFinished` nor `loadingFailed`,
 * so `response.body()` never settles: the page awaits `window.__riftyNavigationCaptured(href)`
 * before it reads or removes a frame it sent to `href`, once that committed; it returns once the body ended and
 * the frame's document loaded, and a body or load that never ends reds here, naming the port.
 */
async function captureNavigationResponses(page: Page): Promise<CapturedNavigationResponse[]> {
  const captured: CapturedNavigationResponse[] = [];
  const responses = new Map<string, PlaywrightResponse>();
  const arrivals = new Map<string, () => void>();
  page.on('response', (resp) => {
    if (!resp.request().isNavigationRequest() || !resp.url().includes('/preview/')) return;
    responses.set(resp.url(), resp);
    arrivals.get(resp.url())?.();
  });
  await page.exposeFunction('__riftyNavigationCaptured', async (href: string) => {
    const port = /\/preview\/(\d+)\//.exec(href)?.[1] ?? '?';
    let resp = responses.get(href);
    let loading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const ms = String(NAVIGATION_SETTLE_MS);
        const nav = `navigation response ${String(resp?.status())} for ${href}`;
        reject(
          new Error(
            resp === undefined
              ? `preview port ${port}: no navigation response for ${href} within ${ms} ms`
              : loading
                ? `preview port ${port}: ${nav}: body ended, the document did not load within ${ms} ms`
                : `preview port ${port}: ${nav} arrived, its body did not end within ${ms} ms`,
          ),
        );
      }, NAVIGATION_SETTLE_MS);
    });
    try {
      resp ??= await Promise.race([
        new Promise<PlaywrightResponse>((arrived) => {
          arrivals.set(href, () => arrived(responses.get(href)!));
        }),
        deadline,
      ]);
      const [headers, body] = await Promise.race([
        Promise.all([resp.allHeaders(), resp.body()]),
        deadline,
      ]);
      captured.push({
        url: resp.url(),
        status: resp.status(),
        statusText: resp.statusText(),
        headers,
        decodedBody: new Uint8Array(body),
      });
      loading = true;
      await Promise.race([resp.frame().waitForLoadState('load', { timeout: 0 }), deadline]);
    } finally {
      clearTimeout(timer);
      arrivals.delete(href);
    }
  });
  return captured;
}

function sendNodeHttp(port: number, hostHeader: string): Promise<OracleReply> {
  return new Promise((resolveReply, rejectReply) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/', headers: { host: hostHeader } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolveReply({
            statusCode: res.statusCode ?? 0,
            statusMessage: res.statusMessage ?? '',
            contentType: String(res.headers['content-type'] ?? ''),
            vary: String(res.headers.vary ?? ''),
            body: buf.toString('utf8'),
            rawBytes: new Uint8Array(buf),
          });
        });
      },
    );
    req.on('error', rejectReply);
    req.end();
  });
}

async function runRealNodeViteOracle(blockedHost: string): Promise<{
  readonly viteVersion: string;
  readonly allowed: OracleReply;
  readonly blocked: OracleReply;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-vite7-host-oracle-'));
  let server: ViteDevServer | null = null;
  try {
    const raw = gunzipSync(
      readFileSync(resolve('apps/playground/public/snapshots/vite-node-modules.json.gz')),
    ).toString('utf8');
    const snapshot = JSON.parse(raw) as BakedViteSnapshot;
    for (const relDir of snapshot.nodeModules.directories ?? []) {
      mkdirSync(join(dir, 'node_modules', relDir), { recursive: true });
    }
    for (const file of snapshot.nodeModules.files) {
      if (file.path.startsWith('esbuild/')) continue;
      const abs = join(dir, 'node_modules', file.path);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(
        abs,
        file.encoding === 'base64'
          ? Buffer.from(file.content, 'base64')
          : Buffer.from(file.content, 'utf8'),
      );
    }
    rmSync(join(dir, 'node_modules', 'esbuild'), { recursive: true, force: true });
    symlinkSync(resolve('node_modules', 'esbuild'), join(dir, 'node_modules', 'esbuild'));
    const vitePkg = JSON.parse(
      readFileSync(join(dir, 'node_modules/vite/package.json'), 'utf8'),
    ) as { readonly version: string };
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'vite-host-oracle', type: 'module' }),
    );
    writeFileSync(join(dir, 'index.html'), '<!doctype html><h1>allowed-ok</h1>');

    const port = await freeLocalPort();
    const viteMod = (await import(
      pathToFileURL(join(dir, 'node_modules/vite/dist/node/index.js')).href
    )) as {
      createServer(config: unknown): Promise<ViteDevServer>;
    };
    server = await viteMod.createServer({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { port, host: '127.0.0.1', strictPort: true },
    });
    await server.listen();
    const allowed = await sendNodeHttp(port, `localhost:${String(port)}`);
    const blocked = await sendNodeHttp(port, `${blockedHost}:${String(port)}`);
    return { viteVersion: vitePkg.version, allowed, blocked };
  } finally {
    await server?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('[fault: false-fallback] real Vite without allowedHosts relays 403 Blocked request verbatim to preview iframe', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const blockedHost = 'blocked.example';
  const oracle = await runRealNodeViteOracle(blockedHost);
  expect(oracle.viteVersion).toBe('7.3.6');
  expect(oracle.allowed.statusCode).toBe(200);
  expect(oracle.blocked.statusCode).toBe(403);
  expect(oracle.blocked.statusMessage).toBe('Forbidden');
  expect(oracle.blocked.body).toContain('Blocked request');

  // Actual Chromium iframe navigation responses (status, headers, decoded body).
  const capturedNavs = await captureNavigationResponses(page);
  await gotoHarness(page);

  const workspacePath = process.cwd().replaceAll('\\', '/');
  const observed = await page.evaluate(
    async ({ lockFile, previewPanelCoreUrl, swPkgUrl, blockedHost }) => {
      type Preview = { readonly port: number; readonly url: string };
      type TerminalRun = {
        readonly exited: Promise<{ readonly code: number | null; readonly signal: string | null }>;
      };
      type Terminal = {
        run(line: string): TerminalRun;
        attach(cb: (chunk: string) => void): () => void;
        close(): Promise<void>;
      };
      type ProjectRun = { readonly ready: Promise<Preview> };
      type Project = {
        run(): ProjectRun;
        readonly terminals: { open(): Terminal };
        close(): Promise<void>;
      };
      type Workbench = {
        openProject(definition: unknown): Promise<Project>;
        close(): Promise<void>;
      };

      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects } = (await load(
        '/src/browser-unit/workbench-public-entry.ts',
      )) as {
        openWorkbench(options: unknown): Promise<Workbench>;
        projects: { vite(options: unknown): unknown };
      };
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const { runPreviewFrameWarmup } = (await load(previewPanelCoreUrl)) as {
        runPreviewFrameWarmup(url: string, host: unknown, cfg?: unknown): Promise<string>;
      };
      const { getSwTransportErrorToken } = (await load(swPkgUrl)) as {
        getSwTransportErrorToken(controller: object | null | undefined): string | undefined;
      };

      const workbench = await openWorkbench({
        deployment: {
          workers: assets.workers,
          serviceWorker: { url: '/sw.js', scope: '/' },
          wasm: assets.wasm,
          previewProbeTimeoutMs: 30_000,
        },
        packageAcquisition: { registryUrl: '/npm-registry' },
        storage: { persistence: 'ephemeral' },
      });

      // The page's word to the Worker that keeps its channels (ADR-0740): `{ id, frame }`.
      const origPostMessage = Worker.prototype.postMessage;
      try {
        const project = await workbench.openProject(
          projects.vite({
            id: 'browser-unit-vite-blocked-host',
            viteVersion: '7.3.6',
            files: {
              '/index.html': '<!doctype html><h1>allowed-ok</h1>',
              '/vite.config.js':
                'export default { optimizeDeps: { noDiscovery: true, include: [] } };\n',
              ...lockFile,
            },
          }),
        );

        // Activate disallowed Host fault-injection BEFORE `project.run().ready` so we
        // prove Workbench readiness itself resolves on Vite's real 403 Blocked request.
        // (`synthesizePreviewUrl` always uses `localhost:<port>`, which Vite allows
        // naturally; Browser Fetch forbids setting `Host` from page JS.)
        let injectBlockedHost = true;
        Worker.prototype.postMessage = function (this: Worker, ...args: [unknown, Transferable[]]) {
          const word = Object(args[0]) as { readonly id: number; readonly frame?: unknown };
          const frame = Object(word.frame) as { requestId?: string };
          if (injectBlockedHost && frame.requestId !== undefined) {
            const req = frame as {
              url?: string;
              headers?: [string, string][];
            };
            if (typeof req.url === 'string') {
              const m = /^http:\/\/localhost:(\d+)(\/.*)?$/.exec(req.url);
              if (m) {
                const portStr = m[1]!;
                const disallowedAuthority = `${blockedHost}:${portStr}`;
                const url = req.url.replace(`localhost:${portStr}`, disallowedAuthority);
                const headers = [...(req.headers ?? []), ['host', disallowedAuthority]];
                return origPostMessage.call(this, { ...word, frame: { ...req, url, headers } });
              }
            }
          }
          return origPostMessage.apply(this, args);
        };

        const preview = await project.run().ready;
        const swToken = getSwTransportErrorToken(navigator.serviceWorker.controller);

        const fetchTimed = async (url: string) => {
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 8_000);
          try {
            const response = await fetch(url, { cache: 'no-store', signal: ac.signal });
            const rawBytes = Array.from(new Uint8Array(await response.arrayBuffer()));
            return {
              status: response.status,
              statusText: response.statusText,
              contentType: response.headers.get('content-type') ?? '',
              vary: response.headers.get('vary') ?? '',
              transportError: response.headers.get('x-rifty-preview-error'),
              body: new TextDecoder().decode(new Uint8Array(rawBytes)),
              rawBytes,
            };
          } finally {
            clearTimeout(timer);
          }
        };

        // Node holds the navigation's body and sees its load before the frame goes.
        const frameSettled = (href: string) =>
          (window as unknown as NavigationCaptureWindow).__riftyNavigationCaptured(href);

        const runWarmupIntoIframe = async (
          url: string,
          warmupTimeoutMs: number,
          probeTimeoutMs = 2_000,
        ) => {
          let frame: HTMLIFrameElement | undefined = document.createElement('iframe');
          document.body.append(frame);
          let wake: (() => void) | null = null;
          let probes = 0;
          let completed503 = 0;
          const observed503Markers: string[] = [];
          try {
            let late: string | undefined;
            const ended = await runPreviewFrameWarmup(
              url,
              {
                fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
                  probes += 1;
                  const res = await fetch(input, init);
                  if (res.status === 503) {
                    completed503 += 1;
                    const marker = res.headers.get('x-rifty-preview-error');
                    if (marker) observed503Markers.push(marker);
                  }
                  return res;
                },
                currentFrame: () => frame,
                remountFrame: () => {
                  frame?.remove();
                  frame = document.createElement('iframe');
                  document.body.append(frame);
                },
                committed: () =>
                  (frame?.contentWindow?.location.href ?? 'about:blank') !== 'about:blank',
                armWake: () =>
                  new Promise<void>((resolve) => {
                    wake = resolve;
                  }),
                fireWake: () => wake?.(),
                isAlive: () => late === undefined,
                late: (phase: string) => {
                  late = phase;
                },
                serviceWorker: navigator.serviceWorker,
              },
              {
                warmupTimeoutMs,
                warmupIntervalMs: 60,
                probeTimeoutMs,
                commitTimeoutMs: 4_000,
                commitIntervalMs: 50,
              },
            );
            const href = frame?.contentWindow?.location.href ?? null;
            if (href !== null && href !== 'about:blank')
              await frameSettled(new URL(url, location.href).href);
            return {
              phase: late ?? ended,
              probes,
              completed503,
              observed503Markers,
              href,
              heading: frame?.contentDocument?.querySelector('h1')?.textContent ?? null,
              text: frame?.contentDocument?.body?.textContent ?? null,
            };
          } finally {
            frame?.remove();
          }
        };

        // 1. Disallowed Host (403) through SW fetch + core warmup + real iframe navigation.
        const blockedFetch = await fetchTimed(preview.url);
        const blockedIframe = await runWarmupIntoIframe(preview.url, 5_000);

        // 2. Allowed Host (localhost:<port>, zero injection) through SW fetch + iframe.
        injectBlockedHost = false;
        Worker.prototype.postMessage = origPostMessage;
        const allowedUrl = `${preview.url}?__rifty_allowed_host=1`;
        const allowedFetch = await fetchTimed(allowedUrl);
        const allowedIframe = await runWarmupIntoIframe(allowedUrl, 5_000);

        // 3. Natural (zero-injection) cross-realm loopback `http.request` with explicit Host.
        const term = project.terminals.open();
        let termOut = '';
        term.attach((chunk) => {
          termOut += chunk;
        });
        const loopbackScript = [
          "const http = require('node:http');",
          'function probe(hostHeader) {',
          '  return new Promise((resolve, reject) => {',
          `    const req = http.request({ host: '127.0.0.1', port: ${String(preview.port)}, path: '/', headers: { host: hostHeader } }, (res) => {`,
          '      const chunks = [];',
          "      res.on('data', (chunk) => { chunks.push(chunk); });",
          "      res.on('end', () => { const buf = Buffer.concat(chunks); resolve({ statusCode: res.statusCode, statusMessage: res.statusMessage, contentType: res.headers['content-type'] ?? '', vary: res.headers.vary ?? '', body: buf.toString('utf8'), rawBytes: Array.from(buf) }); });",
          '    });',
          "    req.on('error', reject);",
          '    req.end();',
          '  });',
          '}',
          `Promise.all([probe('localhost:${String(preview.port)}'), probe('${blockedHost}:${String(preview.port)}')]).then((out) => console.log('__LOOPBACK__=' + JSON.stringify(out)));`,
        ].join('\n');
        const encoded = btoa(loopbackScript);
        const termExit = await term.run(
          `node -e "require('node:fs').writeFileSync('host-probe.cjs', Buffer.from('${encoded}', 'base64')); require('./host-probe.cjs')"`,
        ).exited;
        await term.close();

        // 4. Negative control: after close, SW 503 carries the proven SW instance nonce
        //    and warmup receives >= 2 completed 503s (not aborted timeouts) without navigating.
        await project.close();
        const revokedFetch = await fetchTimed(preview.url);
        const revokedWarmup = await runWarmupIntoIframe(preview.url, 7_500, 4_000);

        return {
          previewUrl: preview.url,
          swToken,
          allowedFetch,
          allowedIframe,
          blockedFetch,
          blockedIframe,
          termExit,
          termOut,
          revokedFetch,
          revokedWarmup,
        };
      } finally {
        Worker.prototype.postMessage = origPostMessage;
        await workbench.close();
      }
    },
    {
      lockFile: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
      previewPanelCoreUrl: `/@fs${workspacePath}/apps/playground/src/components/preview-panel-core.ts`,
      swPkgUrl: `/@fs${workspacePath}/packages/service-worker/src/index.ts`,
      blockedHost,
    },
  );

  // Proven per-SW-activation random nonce is negotiated and non-empty.
  expect(typeof observed.swToken).toBe('string');
  expect(observed.swToken!.length).toBeGreaterThan(8);
  expect(observed.swToken).not.toBe('sw');

  // Disallowed Host (403) parity (status, headers, decoded body) on the ACTUAL Playwright-captured
  // iframe navigation response.
  const blockedNav = capturedNavs.find(
    (nav) => nav.url.endsWith(observed.previewUrl) && !nav.url.includes('__rifty_allowed_host=1'),
  );
  expect(blockedNav, `captured navs: ${capturedNavs.map((n) => n.url).join(', ')}`).toBeDefined();
  expect(blockedNav!.status).toBe(oracle.blocked.statusCode);
  expect(blockedNav!.headers['content-type']).toBe(oracle.blocked.contentType);
  expect(blockedNav!.headers.vary).toBe(oracle.blocked.vary);
  expect(blockedNav!.headers['x-rifty-preview-error']).toBeUndefined();
  expect(Buffer.from(blockedNav!.decodedBody).equals(Buffer.from(oracle.blocked.rawBytes))).toBe(
    true,
  );

  // Disallowed Host (403) verbatim parity on SW fetch + core warmup + iframe DOM.
  expect(observed.blockedFetch).toEqual({
    status: oracle.blocked.statusCode,
    statusText: oracle.blocked.statusMessage,
    contentType: oracle.blocked.contentType,
    vary: oracle.blocked.vary,
    transportError: null,
    body: oracle.blocked.body,
    rawBytes: Array.from(oracle.blocked.rawBytes),
  });
  expect(observed.blockedIframe.phase).toBe('live');
  expect(observed.blockedIframe.probes).toBe(1);
  expect(observed.blockedIframe.text).toBe(oracle.blocked.body);

  // Allowed Host (200) parity — ADR-0189 injects the loopback WebSocket bridge script into
  // `text/html` preview responses, so the HTML document preserves the Vite payload plus that script.
  expect(observed.allowedFetch.status).toBe(oracle.allowed.statusCode);
  expect(observed.allowedFetch.statusText).toBe(oracle.allowed.statusMessage);
  expect(observed.allowedFetch.contentType).toContain('text/html');
  expect(observed.allowedFetch.transportError).toBeNull();
  expect(observed.allowedFetch.body).toContain('<h1>allowed-ok</h1>');
  expect(observed.allowedIframe.phase).toBe('live');
  expect(observed.allowedIframe.heading).toBe('allowed-ok');

  // Natural (zero-injection) cross-realm loopback http.request parity with Node oracle.
  expect(observed.termExit).toEqual({ code: 0, signal: null });
  const match = /__LOOPBACK__=(\[[^\n]+\])/.exec(observed.termOut);
  expect(match, observed.termOut).not.toBeNull();
  const [loopbackAllowed, loopbackBlocked] = JSON.parse(match![1]!) as [
    Omit<OracleReply, 'rawBytes'> & { readonly rawBytes: number[] },
    Omit<OracleReply, 'rawBytes'> & { readonly rawBytes: number[] },
  ];
  expect(loopbackAllowed.statusCode).toBe(oracle.allowed.statusCode);
  expect(loopbackAllowed.statusMessage).toBe(oracle.allowed.statusMessage);
  expect(loopbackBlocked).toEqual({
    statusCode: oracle.blocked.statusCode,
    statusMessage: oracle.blocked.statusMessage,
    contentType: oracle.blocked.contentType,
    vary: oracle.blocked.vary,
    body: oracle.blocked.body,
    rawBytes: Array.from(oracle.blocked.rawBytes),
  });

  // Revoked SW 503 carries the proven SW instance nonce and keeps warmup polling to unreachable.
  expect(observed.revokedFetch.status).toBe(503);
  expect(observed.revokedFetch.transportError).toBe(observed.swToken);
  expect(observed.revokedWarmup.phase).toBe('unreachable');
  expect(observed.revokedWarmup.completed503).toBeGreaterThanOrEqual(2);
  expect(observed.revokedWarmup.observed503Markers.length).toBe(
    observed.revokedWarmup.completed503,
  );
  expect(observed.revokedWarmup.observed503Markers.every((m) => m === observed.swToken)).toBe(true);
  expect(observed.revokedWarmup.href).toBe('about:blank');
});

test('[fault: false-fallback] natural (zero-injection) guest HTTP 404, 500, and spoofed 503 resolve run.ready and render verbatim in iframe', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const capturedNavs = await captureNavigationResponses(page);
  await gotoHarness(page);

  const cases = [
    {
      port: 4414,
      status: 404,
      statusText: 'Not Found',
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: 'upstream-404-not-found-body',
    },
    {
      port: 4415,
      status: 500,
      statusText: 'Internal Server Error',
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: 'upstream-500-error-body',
    },
    {
      port: 4416,
      status: 503,
      statusText: 'Service Unavailable',
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        // Guest-spoofed header value must NOT fool the proven per-SW-instance nonce.
        'x-rifty-preview-error': 'bridge',
      },
      body: 'upstream-503-guest-maintenance',
    },
  ] as const;

  const workspacePath = process.cwd().replaceAll('\\', '/');
  try {
    const results = await page.evaluate(
      async ({ fixtureUrl, previewPanelCoreUrl, cases }) => {
        const fixture = await import(/* @vite-ignore */ fixtureUrl);
        const { runPreviewFrameWarmup } = (await import(
          /* @vite-ignore */ previewPanelCoreUrl
        )) as {
          runPreviewFrameWarmup(url: string, host: unknown, cfg?: unknown): Promise<string>;
        };

        // Node holds the navigation's body and sees its load before the frame goes.
        const frameSettled = (href: string) =>
          (window as unknown as NavigationCaptureWindow).__riftyNavigationCaptured(href);

        const out: Array<{
          readonly port: number;
          readonly readyUrl: string;
          readonly phase: string;
          readonly probes: number;
          readonly iframeText: string | null;
        }> = [];

        for (const c of cases) {
          const serverJs = [
            "import { createServer } from 'node:http';",
            'createServer((_req, res) => {',
            `  res.writeHead(${String(c.status)}, ${JSON.stringify(c.headers)});`,
            `  res.end(${JSON.stringify(c.body)});`,
            `}).listen(${String(c.port)}, () => console.log('READY:' + ${String(c.port)}));`,
          ].join('\n');

          await fixture.openSealedWorkbenchFixture({
            workspaceId: `bu-natural-non2xx-${String(c.port)}`,
            plan: {
              kind: 'node-server',
              id: 'scratch',
              starterId: `bu-natural-non2xx-${String(c.port)}`,
              templateId: `browser-unit:natural-non2xx-${String(c.port)}`,
              files: {
                '/package.json': JSON.stringify({ name: 'non2xx-guest', type: 'module' }),
                '/server.js': serverJs,
              },
              firstMaterialization: { kind: 'install' },
              entryPath: '/server.js',
              port: c.port,
            },
          });

          try {
            const session = fixture.currentProject();
            const handle = await session.run().ready;

            let frame: HTMLIFrameElement | undefined = document.createElement('iframe');
            document.body.append(frame);
            let wake: (() => void) | null = null;
            let probes = 0;
            try {
              let late: string | undefined;
              const ended = await runPreviewFrameWarmup(
                handle.url,
                {
                  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => {
                    probes += 1;
                    return fetch(input, init);
                  },
                  currentFrame: () => frame,
                  remountFrame: () => {
                    frame?.remove();
                    frame = document.createElement('iframe');
                    document.body.append(frame);
                  },
                  committed: () =>
                    (frame?.contentWindow?.location.href ?? 'about:blank') !== 'about:blank',
                  armWake: () =>
                    new Promise<void>((resolve) => {
                      wake = resolve;
                    }),
                  fireWake: () => wake?.(),
                  isAlive: () => late === undefined,
                  late: (phase: string) => {
                    late = phase;
                  },
                  serviceWorker: navigator.serviceWorker,
                },
                {
                  warmupTimeoutMs: 5_000,
                  warmupIntervalMs: 60,
                  probeTimeoutMs: 2_000,
                  commitTimeoutMs: 4_000,
                  commitIntervalMs: 50,
                },
              );
              const href = frame?.contentWindow?.location.href;
              if (href !== undefined && href !== 'about:blank')
                await frameSettled(new URL(handle.url, location.href).href);
              out.push({
                port: c.port,
                readyUrl: handle.url,
                phase: late ?? ended,
                probes,
                iframeText: frame?.contentDocument?.body?.textContent ?? null,
              });
            } finally {
              frame?.remove();
            }
          } finally {
            await fixture.closeSealedWorkbenchFixture();
          }
        }
        return out;
      },
      {
        fixtureUrl: sealedWorkbenchFixtureUrl,
        previewPanelCoreUrl: `/@fs${workspacePath}/apps/playground/src/components/preview-panel-core.ts`,
        cases,
      },
    );

    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i]!;
      const r = results[i]!;
      const at = `port ${String(c.port)}`;
      expect(r.readyUrl, at).toBe(`/preview/${String(c.port)}/`);
      expect(r.phase, at).toBe('live');
      expect(r.probes, at).toBe(1);
      expect(r.iframeText, at).toBe(c.body);

      const nav = capturedNavs.find((n) => n.url.endsWith(`/preview/${String(c.port)}/`));
      expect(nav, `missing iframe nav for ${at}`).toBeDefined();
      expect(nav!.status, at).toBe(c.status);
      expect(Buffer.from(nav!.decodedBody).equals(Buffer.from(c.body, 'utf8')), at).toBe(true);
      if (c.status === 503) {
        expect(nav!.headers['x-rifty-preview-error'], at).toBe('bridge');
      } else {
        expect(nav!.headers['x-rifty-preview-error'], at).toBeUndefined();
      }
    }
  } finally {
    await closeOwner(page);
  }
});

test('[fault: provenance-lie] Chromium SW idle-thread restart rotates token under same controller and revoked 503 stays unreachable', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);

  const workspacePath = process.cwd().replaceAll('\\', '/');
  const swPkgUrl = `/@fs${workspacePath}/packages/service-worker/src/index.ts`;
  const previewPanelCoreUrl = `/@fs${workspacePath}/apps/playground/src/components/preview-panel-core.ts`;
  const port = 4429;

  try {
    // 1. Boot a quick node-server preview so the SW is proven and its initial token is cached.
    const before = await page.evaluate(
      async ({ fixtureUrl, swPkgUrl, port }) => {
        const fixture = await import(/* @vite-ignore */ fixtureUrl);
        const { getSwTransportErrorToken } = (await import(/* @vite-ignore */ swPkgUrl)) as {
          getSwTransportErrorToken(controller: object | null | undefined): string | undefined;
        };
        await fixture.openSealedWorkbenchFixture({
          workspaceId: 'bu-sw-restart-token-rotation',
          plan: {
            kind: 'node-server',
            id: 'scratch',
            starterId: 'bu-sw-restart-token-rotation',
            templateId: 'browser-unit:sw-restart-token-rotation',
            files: {
              '/package.json': JSON.stringify({ name: 'sw-restart-guest', type: 'module' }),
              '/server.js': [
                "import { createServer } from 'node:http';",
                `createServer((_req, res) => res.end('ok')).listen(${String(port)});`,
              ].join('\n'),
            },
            firstMaterialization: { kind: 'install' },
            entryPath: '/server.js',
            port,
          },
        });
        const handle = await fixture.currentProject().run().ready;
        const tokenBefore = getSwTransportErrorToken(navigator.serviceWorker.controller);
        (window as unknown as { __riftyCtrlBefore?: ServiceWorker | null }).__riftyCtrlBefore =
          navigator.serviceWorker.controller;
        await fixture.closeSealedWorkbenchFixture();
        return { url: handle.url, tokenBefore };
      },
      { fixtureUrl: sealedWorkbenchFixtureUrl, swPkgUrl, port },
    );
    expect(typeof before.tokenBefore).toBe('string');
    expect(before.tokenBefore!.length).toBeGreaterThan(8);

    // 2. Stop the live SW thread via Chromium CDP (same controller identity, re-evaluates sw.js on next fetch).
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await cdp.detach();

    // 3. Probe the revoked preview URL: restarted SW stamps a fresh token !== tokenBefore;
    //    verifyPreviewUpstreamResponse refreshes via SW_PING and keeps warmup unreachable.
    const after = await page.evaluate(
      async ({ previewPanelCoreUrl, swPkgUrl, url }) => {
        const { runPreviewFrameWarmup } = (await import(
          /* @vite-ignore */ previewPanelCoreUrl
        )) as {
          runPreviewFrameWarmup(url: string, host: unknown, cfg?: unknown): Promise<string>;
        };
        const { getSwTransportErrorToken } = (await import(/* @vite-ignore */ swPkgUrl)) as {
          getSwTransportErrorToken(controller: object | null | undefined): string | undefined;
        };
        const ctrlBefore = (window as unknown as { __riftyCtrlBefore?: ServiceWorker | null })
          .__riftyCtrlBefore;
        const sameController = navigator.serviceWorker.controller === ctrlBefore;
        const cachedBeforeProbe = getSwTransportErrorToken(navigator.serviceWorker.controller);

        let frame: HTMLIFrameElement | undefined = document.createElement('iframe');
        document.body.append(frame);
        let wake: (() => void) | null = null;
        let completed503 = 0;
        const observedMarkers: string[] = [];
        try {
          let late: string | undefined;
          const ended = await runPreviewFrameWarmup(
            url,
            {
              fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
                const res = await fetch(input, init);
                if (res.status === 503) {
                  completed503 += 1;
                  const marker = res.headers.get('x-rifty-preview-error');
                  if (marker) observedMarkers.push(marker);
                }
                return res;
              },
              currentFrame: () => frame,
              remountFrame: () => {
                frame?.remove();
                frame = document.createElement('iframe');
                document.body.append(frame);
              },
              committed: () =>
                (frame?.contentWindow?.location.href ?? 'about:blank') !== 'about:blank',
              armWake: () =>
                new Promise<void>((resolve) => {
                  wake = resolve;
                }),
              fireWake: () => wake?.(),
              isAlive: () => late === undefined,
              late: (phase: string) => {
                late = phase;
              },
              serviceWorker: navigator.serviceWorker,
            },
            {
              warmupTimeoutMs: 7_500,
              warmupIntervalMs: 60,
              probeTimeoutMs: 4_000,
              commitTimeoutMs: 4_000,
              commitIntervalMs: 50,
            },
          );
          const cachedAfterProbe = getSwTransportErrorToken(navigator.serviceWorker.controller);
          return {
            sameController,
            cachedBeforeProbe,
            cachedAfterProbe,
            phase: late ?? ended,
            completed503,
            observedMarkers,
            href: frame?.contentWindow?.location.href ?? null,
          };
        } finally {
          frame?.remove();
        }
      },
      { previewPanelCoreUrl, swPkgUrl, url: before.url },
    );

    expect(after.sameController).toBe(true);
    expect(after.cachedBeforeProbe).toBe(before.tokenBefore);
    expect(after.completed503).toBeGreaterThanOrEqual(2);
    expect(after.observedMarkers.length).toBeGreaterThanOrEqual(2);
    expect(after.observedMarkers[0]).not.toBe(before.tokenBefore);
    expect(after.cachedAfterProbe).toBe(after.observedMarkers[0]);
    expect(after.phase).toBe('unreachable');
    expect(after.href).toBe('about:blank');
  } finally {
    await closeOwner(page);
  }
});
