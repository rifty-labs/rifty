import { resolve } from 'node:path';
import { build } from 'esbuild';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The service worker's two compositions over the same parts (epic no-coi-composable-sandbox, map
 * item 6): stock `@riftydev/service-worker/sw` composes the lifecycle and ping, preview routing
 * (net's) and the sync-fs bridge; the frontend-build set's (`no-coi-frontend-build-sw.ts`) leaves
 * preview routing out. Each built from sources as a host's bundler would, from its entry (as the
 * lane's `sw-plugin.ts`: from sources, a bare `import '@riftydev/service-worker/sw'` is dropped, the
 * package's `sideEffects` naming only `dist/sw.js`); a source counts when it emits bytes.
 */
const SET_SW = 'tests/no-coi/fixtures/no-coi-frontend-build-sw.ts';
const sw = (file: string) => `packages/service-worker/src/${file}.ts`;
const LIFECYCLE = [sw('control-ping'), sw('protocol'), sw('sw-lifecycle')];
const SYNC_FS = [sw('sync-fs-bridge')];
/** What only preview routing reaches: the stock graph less the set's (`preview-owner-binding.ts` is types). */
const PREVIEW_ROUTING = [
  'packages/io/src/loopback.ts',
  'packages/io/src/preview-protocol.ts',
  sw('owner-binding-port-aware'),
  sw('owner-binding-window'),
  sw('owner-binding-worker'),
  sw('owner-resolver'),
  sw('preview-bridge'),
  sw('preview-configuration'),
  sw('preview-download'),
  sw('preview-frames'),
  sw('preview-redirect'),
  sw('ready-clients'),
  sw('route-preview'),
];

async function emitted(entry: string): Promise<string[]> {
  const result = await build({
    entryPoints: [resolve(entry)],
    bundle: true,
    minify: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    outfile: 'sw.js',
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  return Object.values(result.metafile.outputs)
    .flatMap((output) => Object.entries(output.inputs))
    .filter(([, input]) => input.bytesInOutput > 0)
    .map(([path]) => path)
    .sort();
}

describe('service worker compositions, built from sources', () => {
  it("the set's holds no source of preview routing: the lifecycle and ping, the sync-fs bridge", async () => {
    const set = await emitted(SET_SW);
    expect(set).toEqual([SET_SW, ...LIFECYCLE, ...SYNC_FS].sort());
    const stock = await emitted(sw('sw'));
    expect(stock.filter((path) => !set.includes(path))).toEqual(
      [sw('sw'), ...PREVIEW_ROUTING].sort(),
    );
  });

  it('stock ./sw holds both parts over the same lifecycle', async () => {
    expect(await emitted(sw('sw'))).toEqual(
      [sw('sw'), ...LIFECYCLE, ...SYNC_FS, ...PREVIEW_ROUTING].sort(),
    );
  });
});

describe("the set's service worker", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('states only the sync-fs bridge in its handshake answer and answers no preview request', async () => {
    const listeners: Record<string, ((event: unknown) => void)[]> = { message: [], fetch: [] };
    vi.stubGlobal('self', {
      addEventListener(type: string, listener: (event: unknown) => void): void {
        listeners[type]?.push(listener);
      },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
      location: { href: 'https://h/no-coi-frontend-build-sw.js' },
      registration: { scope: 'https://h/' },
    });
    await import('../no-coi/fixtures/no-coi-frontend-build-sw.ts');
    const reply = new MessageChannel();
    const answer = new Promise<unknown>((resolve) => {
      reply.port1.onmessage = (event) => resolve(event.data);
    });
    for (const listener of listeners.message!)
      listener({
        data: { type: 'rifty-sync-fs-open/v1', token: 'token' },
        source: { id: 'page' },
        ports: [reply.port2],
      });
    expect(await answer).toEqual({
      endpoint: 'https://h/__rifty_sync_fs/page/token?answers=marked',
      parts: ['sync-fs'],
    });
    reply.port1.close();
    const answered = vi.fn();
    for (const url of ['https://h/preview/5173/', 'https://h/preview/5173/src/main.ts'])
      for (const listener of listeners.fetch!)
        listener({ request: new Request(url), clientId: 'page', respondWith: answered });
    expect(answered).not.toHaveBeenCalled();
  });
});
