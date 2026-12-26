import { createHook } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { captureHostStreams } from '@riftydev/io';
import { browserWebStreams } from '@riftydev/io/internal/web-streams';
import { computeIntegrity } from '@riftydev/npm-client';
import { installHostAsyncKeepalive } from '@riftydev/runtime-js';
import { installProcessGlobals, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { installTimerGlobals } from '@riftydev/runtime-js/builtins/timers';
import { activeRefs } from '@riftydev/runtime-js/internal';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { captureTwinHost } from './no-coi-install-context.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import { TWIN_CACHE_PREFIX } from './no-coi-project-fs.ts';
import { childTwinHandler, createTwinPreparation } from './no-coi-twin-preparation.ts';
import { invocationTwins } from './no-coi-twin-rules.ts';

it('a child archive arriving at parent exit cannot hold the guest loop or lose exit 7', async () => {
  const fs = new MemoryFsSync();
  const version = '4.70.1';
  const name = '@rollup/wasm-node';
  const origin = 'https://registry.test';
  const base = 'https://proxy.test/npm';
  const bytes = new Uint8Array(
    readFileSync(
      new URL(
        '../../../../tests/integration/fixtures/registry/vite-trees/wasm-node-4.70.1.tgz',
        import.meta.url,
      ),
    ),
  );
  const dist = { integrity: await computeIntegrity(bytes), tarball: `${origin}/rollup.tgz` };
  fs.loadFixture({
    '/plain/exit.cjs': 'console.log("release");process.exit(7)',
    '/app/node_modules/.package-lock.json': JSON.stringify({
      packages: { 'node_modules/rollup': { version } },
    }),
  });
  let reached!: () => void;
  let release!: () => void;
  const requested = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal('fetch', async (url: string) => {
    if (!url.endsWith('.tgz'))
      return Response.json({ name, versions: { [version]: { name, version, dist } } });
    reached();
    await held;
    return new Response(bytes);
  });
  const host = captureTwinHost();
  const prepare = createTwinPreparation(
    fs,
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => JSON.stringify({ origin, base }),
    host,
  );
  const handler = childTwinHandler(prepare, host);
  const ask = () => handler({ cwd: '/app', name: 'rollup', version }, { callerPid: 5 });
  const blob = Object.getOwnPropertyDescriptors(Blob.prototype);
  const subtle = Object.getOwnPropertyDescriptors(SubtleCrypto.prototype);
  let peak = activeRefs();
  const sample = () => {
    peak = Math.max(peak, activeRefs());
  };
  const observer = createHook({
    init: sample,
    before: sample,
    after: sample,
    promiseResolve: sample,
  });
  try {
    setSyncMirror(fs);
    vi.stubGlobal('process', riftyProcess);
    installProcessGlobals();
    for (const key of [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
    ] as const)
      vi.stubGlobal(key, globalThis[key]);
    installTimerGlobals();
    // The Worker captures the host's classes and installs its web streams before wrapping the host
    // Blob prototype (`installFetchGlobals`).
    captureHostStreams();
    browserWebStreams({});
    installHostAsyncKeepalive({ Blob, SubtleCrypto, ReadableStream });
    observer.enable();
    // A pending request from an unref'd child. Release on stdout, before the terminal drain.
    const load = ask();
    await requested;
    const result = await runNoCoiProjectCommand(
      { project: { root: '/plain' }, cwd: '/plain', command: 'node exit.cjs', env: {} },
      new AbortController().signal,
      {
        fs,
        flush: async () => 'memory',
        effects: () => 'no',
        cancelTwins: prepare.cancel,
        prepareTwins: async (cwd, entry) => invocationTwins(await prepare(cwd, entry)),
        onOutput: (chunk, stream) => {
          if (stream === 'stdout' && chunk.includes('release')) release();
        },
      },
    );
    await load;
    // The parent can cancel mid-download. Also cover full extraction and receipt hashing.
    const completed = await ask();
    observer.disable();
    expect.soft(result).toMatchObject({ status: 'exited', exitCode: 7 });
    expect.soft(result.requiresTermination).toBeFalsy();
    expect(completed).toMatchObject({
      results: [{ root: expect.stringContaining(name.replace('/', '+')) }],
    });
    expect(activeRefs()).toBe(0);
    expect(peak).toBe(0);
  } finally {
    observer.disable();
    release();
    await prepare.cancel();
    Object.defineProperties(Blob.prototype, blob);
    Object.defineProperties(SubtleCrypto.prototype, subtle);
    vi.unstubAllGlobals();
    resetSyncMirror();
  }
});
