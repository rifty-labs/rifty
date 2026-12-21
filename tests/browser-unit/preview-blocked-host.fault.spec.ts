/**
 * Slice 1 acceptance proof (epic `fault-honest-sw-preview`, I1):
 * Real Vite 7.3.6 WITHOUT forced `allowedHosts` in rifty preview.
 *
 * Compares live real-Node Vite 7.3.6 against Chromium + rifty preview for:
 *  1. Allowed Host (`localhost:<port>`) -> 200 OK HTML document in iframe.
 *  2. Disallowed Host (`blocked.example:<port>`) -> Vite's real 403 Forbidden
 *     "Blocked request" response relayed verbatim (status, statusText, headers,
 *     exact body bytes) through SW fetch, PreviewPanel warmup + preview iframe,
 *     and cross-realm loopback `http.request` — no hang, no synthetic fallback.
 *  3. Revoked preview after close -> SW 503 with `x-rifty-preview-error: sw`,
 *     so PreviewPanel warmup stays `unreachable` without navigating to a 503.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

interface OracleReply {
  readonly statusCode: number;
  readonly statusMessage: string;
  readonly contentType: string;
  readonly vary: string;
  readonly body: string;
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

function sendNodeHttp(port: number, hostHeader: string): Promise<OracleReply> {
  return new Promise((resolveReply, rejectReply) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/', headers: { host: hostHeader } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolveReply({
            statusCode: res.statusCode ?? 0,
            statusMessage: res.statusMessage ?? '',
            contentType: String(res.headers['content-type'] ?? ''),
            vary: String(res.headers.vary ?? ''),
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectReply);
    req.end();
  });
}

async function runRealNodeViteOracle(blockedHost: string): Promise<{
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
    return { allowed, blocked };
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
  expect(oracle.allowed.statusCode).toBe(200);
  expect(oracle.blocked.statusCode).toBe(403);
  expect(oracle.blocked.statusMessage).toBe('Forbidden');
  expect(oracle.blocked.body).toContain('Blocked request');

  await gotoHarness(page);

  const workspacePath = process.cwd().replaceAll('\\', '/');
  const observed = await page.evaluate(
    async ({ lockFile, previewPanelCoreUrl, blockedHost }) => {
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

      const origPostMessage = BroadcastChannel.prototype.postMessage;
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
        const preview = await project.run().ready;

        const fetchTimed = async (url: string) => {
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 8_000);
          try {
            const response = await fetch(url, { cache: 'no-store', signal: ac.signal });
            return {
              status: response.status,
              statusText: response.statusText,
              contentType: response.headers.get('content-type') ?? '',
              vary: response.headers.get('vary') ?? '',
              transportError: response.headers.get('x-rifty-preview-error'),
              body: await response.text(),
            };
          } finally {
            clearTimeout(timer);
          }
        };

        const runWarmupIntoIframe = async (url: string, warmupTimeoutMs: number) => {
          let frame: HTMLIFrameElement | undefined = document.createElement('iframe');
          document.body.append(frame);
          let wake: (() => void) | null = null;
          let probes = 0;
          try {
            const phase = await runPreviewFrameWarmup(
              url,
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
                  (frame?.contentWindow?.location.href ?? 'about:blank').includes(url),
                armWake: () =>
                  new Promise<void>((resolve) => {
                    wake = resolve;
                  }),
                fireWake: () => wake?.(),
                isAlive: () => true,
              },
              {
                warmupTimeoutMs,
                warmupIntervalMs: 100,
                probeTimeoutMs: 2_000,
                commitTimeoutMs: 4_000,
                commitIntervalMs: 50,
              },
            );
            return {
              phase,
              probes,
              href: frame?.contentWindow?.location.href ?? null,
              heading: frame?.contentDocument?.querySelector('h1')?.textContent ?? null,
              text: frame?.contentDocument?.body?.textContent ?? null,
            };
          } finally {
            frame?.remove();
          }
        };

        // 1. Allowed Host (localhost:<port>) through SW fetch + PreviewPanel iframe.
        const allowedFetch = await fetchTimed(preview.url);
        const allowedIframe = await runWarmupIntoIframe(preview.url, 5_000);

        // 2. Disallowed Host (blocked.example:<port>) through the REAL SW -> page ->
        //    BroadcastChannel -> worker -> HttpServer -> Vite -> back -> iframe path.
        //    Browser Fetch forbids setting `Host` from page JS, so the test stamps the
        //    disallowed Host onto the tagged `?__rifty_disallowed_host=1` bridge request.
        BroadcastChannel.prototype.postMessage = function (message: unknown) {
          if (
            typeof message === 'object' &&
            message !== null &&
            (message as { type?: string }).type === 'request'
          ) {
            const req = message as {
              url?: string;
              headers?: Record<string, string>;
            };
            if (typeof req.url === 'string' && req.url.includes('__rifty_disallowed_host=1')) {
              const disallowedAuthority = `${blockedHost}:${String(preview.port)}`;
              return origPostMessage.call(this, {
                ...req,
                url: req.url.replace(`localhost:${String(preview.port)}`, disallowedAuthority),
                headers: { ...(req.headers ?? {}), host: disallowedAuthority },
              });
            }
          }
          return origPostMessage.call(this, message);
        };

        const disallowedUrl = `${preview.url}?__rifty_disallowed_host=1`;
        const blockedFetch = await fetchTimed(disallowedUrl);
        const blockedIframe = await runWarmupIntoIframe(disallowedUrl, 5_000);

        // 3. Cross-realm loopback `http.request` with explicit disallowed Host header.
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
          "      let body = '';",
          "      res.on('data', (chunk) => { body += chunk; });",
          "      res.on('end', () => resolve({ statusCode: res.statusCode, statusMessage: res.statusMessage, contentType: res.headers['content-type'] ?? '', vary: res.headers.vary ?? '', body }));",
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

        BroadcastChannel.prototype.postMessage = origPostMessage;

        // 4. Negative control: after close, SW 503 carries transport-error provenance and
        //    PreviewPanel warmup must NOT treat it as live or navigate to the 503.
        await project.close();
        const revokedFetch = await fetchTimed(preview.url);
        const revokedWarmup = await runWarmupIntoIframe(preview.url, 350);

        return {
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
        BroadcastChannel.prototype.postMessage = origPostMessage;
        await workbench.close();
      }
    },
    {
      lockFile: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
      previewPanelCoreUrl: `/@fs${workspacePath}/apps/playground/src/components/preview-panel-core.ts`,
      blockedHost,
    },
  );

  // Allowed Host (200) parity.
  expect(observed.allowedFetch.status).toBe(oracle.allowed.statusCode);
  expect(observed.allowedFetch.statusText).toBe(oracle.allowed.statusMessage);
  expect(observed.allowedFetch.contentType).toContain('text/html');
  expect(observed.allowedFetch.transportError).toBeNull();
  expect(observed.allowedFetch.body).toContain('<h1>allowed-ok</h1>');
  expect(observed.allowedIframe.phase).toBe('live');
  expect(observed.allowedIframe.heading).toBe('allowed-ok');

  // Disallowed Host (403) verbatim parity with real Node Vite 7.3.6 across SW fetch + PreviewPanel iframe.
  expect(observed.blockedFetch).toEqual({
    status: oracle.blocked.statusCode,
    statusText: oracle.blocked.statusMessage,
    contentType: oracle.blocked.contentType,
    vary: oracle.blocked.vary,
    transportError: null,
    body: oracle.blocked.body,
  });
  expect(observed.blockedIframe.phase).toBe('live');
  expect(observed.blockedIframe.probes).toBe(1);
  expect(observed.blockedIframe.text).toBe(oracle.blocked.body);

  // Disallowed Host (403) verbatim parity over cross-realm loopback http.request.
  expect(observed.termExit).toEqual({ code: 0, signal: null });
  const match = /__LOOPBACK__=(\[[^\n]+\])/.exec(observed.termOut);
  expect(match, observed.termOut).not.toBeNull();
  const [loopbackAllowed, loopbackBlocked] = JSON.parse(match![1]!) as [OracleReply, OracleReply];
  expect(loopbackAllowed.statusCode).toBe(oracle.allowed.statusCode);
  expect(loopbackAllowed.statusMessage).toBe(oracle.allowed.statusMessage);
  expect(loopbackBlocked).toEqual(oracle.blocked);

  // Revoked SW 503 stays rejected by PreviewPanel warmup (no false live).
  expect(observed.revokedFetch.status).toBe(503);
  expect(observed.revokedFetch.transportError).toBe('sw');
  expect(observed.revokedWarmup.phase).toBe('unreachable');
  expect(observed.revokedWarmup.href).toBe('about:blank');
});
