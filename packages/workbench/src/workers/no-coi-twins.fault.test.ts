import { readFileSync } from 'node:fs';
import { computeIntegrity } from '@riftydev/npm-client';
import { loadTwinDelivery } from '@riftydev/npm-client/internal';
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { installTimerGlobals } from '@riftydev/runtime-js/builtins/timers';
import { activeRefs } from '@riftydev/runtime-js/internal';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync, linkView, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { installStampPath } from '../glue/install-stamp.ts';
import { captureTwinHost } from './no-coi-install-context.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import { TWIN_CACHE_PREFIX, createNoCoiProjectFs } from './no-coi-project-fs.ts';
import {
  childTwinHandler,
  createTwinLookup,
  createTwinPreparation,
} from './no-coi-twin-preparation.ts';
import { invocationTwins, twinOptions } from './no-coi-twin-rules.ts';

class ObservedFs extends MemoryFsSync {
  stats: string[] = [];
  reads: string[] = [];
  override statSyncOrNull(path: string) {
    this.stats.push(path);
    return super.statSyncOrNull(path);
  }
  override readFileBytesSync(path: string) {
    this.reads.push(path);
    return super.readFileBytesSync(path);
  }
  override realpathSync(path: string) {
    this.stats.push(path);
    return super.realpathSync(path);
  }
}

it('only stats unique Node lookup roots and rereads changed hidden locks', () => {
  const fs = new ObservedFs();
  const lookup = createTwinLookup(fs);
  const path = (dir: string) => `${dir}/node_modules/.package-lock.json`;
  const app = path('/ss/app');
  const paths = [app, path('/ss'), path('')];
  expect(lookup('/ss/app', '/ss/app/index.js')).toEqual([]);
  expect(fs.stats).toEqual(paths);
  expect(fs.reads).toEqual([]);
  fs.loadFixture({ [app]: '{' });
  expect(lookup('/ss', '/ss/app/index.js')).toEqual([]);
  const lock = (version: string) =>
    JSON.stringify({
      packages: {
        'node_modules/foo': { name: 'rollup', version },
        'node_modules/bar/node_modules/rollup': { version },
        'node_modules/lodash': { version: '4.2.0' },
      },
    });
  fs.loadFixture({ [app]: lock('4.63.1') });
  fs.stats.length = 0;
  fs.reads.length = 0;
  for (let i = 0; i < 2; i++)
    expect(lookup('/ss', '/ss/app/node_modules/.bin/rollup')).toEqual([
      { name: 'rollup', version: '4.63.1' },
    ]);
  expect(fs.reads).toEqual([app]);
  expect(fs.stats).toEqual(
    [...Array(2)].flatMap(() => [path('/ss/app/node_modules/.bin'), ...paths]),
  );
  fs.loadFixture({ [app]: lock('4.63.2') });
  expect(lookup('/ss/app')).toEqual([{ name: 'rollup', version: '4.63.2' }]);
  fs.rmSync(app, {});
  expect(lookup('/ss/app')).toEqual([]);
  fs.loadFixture({ [app]: lock('4.63.1') });
  expect(lookup('/ss/app')).toEqual([{ name: 'rollup', version: '4.63.1' }]);
  expect(fs.reads).toEqual([app, app, app]);
});

it('refuses guest writes to the owner receipt through direct paths, links and subtree moves', () => {
  const raw = new MemoryFsSync();
  const project = createNoCoiProjectFs(raw);
  const view = linkView(project.fs);
  const dir = `${TWIN_CACHE_PREFIX}scope+@rollup+wasm-node@4.63.1`;
  const file = `${dir}/.rifty-twin-ready.json`;
  raw.loadFixture({ [file]: 'owner', '/incoming': 'guest' });
  view.symlinkSync(file, '/alias');
  for (const mutate of [
    () => view.writeFileSync('/alias', new Uint8Array()),
    () => view.copyFileSync('/incoming', file),
    () => view.rmSync(dir, { recursive: true }),
    () => view.renameSync(dir, '/other'),
    () => view.renameSync('/incoming', file),
  ])
    expect(mutate).toThrowError(expect.objectContaining({ code: 'EROFS' }));
  expect(new TextDecoder().decode(view.readFileBytesSync(file))).toBe('owner');
});

it('defers registry refusal to the exact entry, preserves the installed shim and rejects stale hints', async () => {
  const fs = new MemoryFsSync();
  const root = '/app/node_modules/rollup';
  const script = `${root}/dist/native.js`;
  const manifest = `${root}/package.json`;
  const lock = '/app/node_modules/.package-lock.json';
  fs.loadFixture({
    [lock]: JSON.stringify({ packages: { 'node_modules/rollup': { version: '4.63.1' } } }),
    [manifest]: JSON.stringify({ name: 'rollup', version: '4.63.1' }),
    [script]: 'throw Error("unexpected native load")',
    [`${root}/nested/dist/native.js`]: 'module.exports=42',
  });
  const prepare = createTwinPreparation(
    fs,
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => undefined,
  );
  const loader = async (cwd: string) =>
    createModuleLoader(fs, { cwd, twinSubstitution: await invocationTwins(await prepare(cwd)) });
  const active = await loader('/app');
  expect(active.require(`${root}/nested/dist/native.js`)).toBe(42);
  expect(() => active.require(script)).toThrow(
    /rollup@4.63.1.delivery.*no connected HTTP registry: set registryOrigin, or run rifty's npm install/,
  );
  fs.loadFixture({ [manifest]: JSON.stringify({ name: 'rollup', version: '4.63.2' }) });
  const stale = await loader('/app');
  expect(() => stale.require(script)).toThrow(/rollup@4.63.2.missing-twin.*npm install/);
  const { BROWSER_TWINS } = await loadTwinDelivery();
  const shim = BROWSER_TWINS.find((rule) => rule.packageName === 'rollup')?.installedSource;
  if (!shim) throw Error('missing installed shim');
  fs.loadFixture({ [script]: shim });
  const bare = await loader('/');
  expect(bare.resolver.resolve(script, { fromFile: '/', esm: false }).id).toBe(script);
  fs.loadFixture({ [script]: `${shim}\n` });
  const edited = await loader('/');
  expect(() => edited.require(script)).toThrow(/rollup@4.63.2.missing-twin/);
});

it('only a fresh child load, consumption or a changed lock retries delivery', async () => {
  const fs = new MemoryFsSync();
  fs.loadFixture({
    '/app/node_modules/.package-lock.json': JSON.stringify({
      packages: {
        'node_modules/rollup': { version: '4.63.1' },
        'node_modules/second': { name: 'rollup', version: '4.63.2' },
      },
    }),
  });
  const config = JSON.stringify({
    origin: 'https://registry.test',
    base: 'https://proxy.test/npm',
  });
  const prepare = createTwinPreparation(
    fs,
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => config,
  );
  let attempts = 0;
  vi.stubGlobal('fetch', async () => {
    attempts++;
    return new Response(null, { status: 404 });
  });
  try {
    const child = { name: 'rollup', version: '4.63.1' };
    const failed = await prepare('/app', undefined, child);
    expect(failed.results).toHaveLength(1);
    expect(failed.results[0]?.error).toContain('missing-twin');
    expect((await prepare('/app', undefined, child)).results).toEqual(failed.results);
    expect(attempts).toBe(2);
    const saved = await prepare('/app');
    await prepare('/app');
    expect(attempts).toBe(3);
    expect(() => twinOptions(saved).ensureTwin('@rollup/wasm-node', child.version)).toThrow(
      /Run the command again/,
    );
    await prepare('/app');
    expect(attempts).toBe(4);
    const lock = '/app/node_modules/.package-lock.json';
    fs.writeFileSync(lock, fs.readFileBytesSync(lock));
    await prepare('/app');
    expect(attempts).toBe(6);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('waits once for a stalled hint, reports it at use and recovers on the next launch', async () => {
  const fs = new MemoryFsSync();
  const lock = '/app/node_modules/.package-lock.json';
  const version = '4.70.1';
  const native = '/app/node_modules/rollup/dist/native.js';
  fs.loadFixture({
    [lock]: JSON.stringify({ packages: { 'node_modules/rollup': { version } } }),
    '/app/node_modules/rollup/package.json': JSON.stringify({ name: 'rollup', version }),
    [native]: 'throw Error("unexpected native load")',
  });
  const name = '@rollup/wasm-node';
  const origin = 'https://registry.test';
  let base = 'https://proxy.test/npm';
  const bytes = new Uint8Array(
    readFileSync(
      new URL(
        '../../../../tests/integration/fixtures/registry/vite-trees/wasm-node-4.70.1.tgz',
        import.meta.url,
      ),
    ),
  );
  const integrity = await computeIntegrity(bytes);
  const prepare = createTwinPreparation(
    fs,
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => JSON.stringify({ origin, base }),
  );
  let attempts = 0;
  let held!: () => void;
  const requested = new Promise<void>((resolve) => {
    held = resolve;
  });
  vi.stubGlobal('fetch', async (url: string) => {
    attempts++;
    if (attempts === 1) {
      held();
      return new Promise<Response>(() => {});
    }
    if (url.endsWith('.tgz')) return new Response(bytes);
    return Response.json({
      name,
      versions: {
        [version]: { name, version, dist: { integrity, tarball: `${origin}/rollup.tgz` } },
      },
    });
  });
  const project = { root: '/app' };
  const run = (command: string) =>
    runNoCoiProjectCommand(
      { project, cwd: project.root, command, env: {} },
      new AbortController().signal,
      {
        fs,
        flush: async () => 'memory',
        effects: () => 'no',
        onOutput: () => {},
        prepareTwins: async (cwd, entry) => invocationTwins(await prepare(cwd, entry)),
      },
    );
  const loader = async () =>
    createModuleLoader(fs, {
      cwd: '/app',
      twinSubstitution: await invocationTwins(await prepare('/app')),
    });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'process');
  try {
    setSyncMirror(fs);
    Object.defineProperty(globalThis, 'process', { configurable: true, value: riftyProcess });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = run('node -e 1');
    await requested;
    await vi.advanceTimersByTimeAsync(30000);
    vi.useRealTimers();
    expect(await first).toMatchObject({ status: 'exited', exitCode: 0 });
    expect(await run('node -e 1')).toMatchObject({ status: 'exited', exitCode: 0 });
    expect(attempts).toBe(1);
    const stale = await loader();
    expect(() => stale.require(native)).toThrow(/rollup@4.70.1.*30000ms.*run the command again/i);
    expect(attempts).toBe(1);
    const ready = await loader();
    expect(ready.resolver.resolve(native, { fromFile: '/app', esm: false }).id).toContain(
      '@rollup+wasm-node@4.70.1/package/dist/native.js',
    );
    const binding = ready.require(native) as { xxhashBase16(data: Uint8Array): string };
    expect(binding.xxhashBase16(new TextEncoder().encode('rifty'))).toBe(
      'cdc72e389be743ab9706abc892db74a1',
    );
    expect(attempts).toBe(3);
    const delivered = await prepare('/app');
    let asks = 0;
    const child = createModuleLoader(fs, {
      cwd: '/app',
      twinSubstitution: await invocationTwins(() => {
        asks++;
        return delivered;
      }),
    });
    for (let i = 0; i < 2; i++)
      expect(child.resolver.resolve(native, { fromFile: '/app', esm: false }).id).toContain(
        '@rollup+wasm-node@4.70.1/package/dist/native.js',
      );
    expect(asks).toBe(1);
    child.invalidate();
    child.resolver.resolve(native, { fromFile: '/app', esm: false });
    expect(asks).toBe(2);
    base = 'https://alternate.test/npm';
    await prepare('/app');
    expect(attempts).toBe(5);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (original) Object.defineProperty(globalThis, 'process', original);
    resetSyncMirror();
  }
});

it('discovers a directory main and a linked entry from the main file’s real directory', async () => {
  const fs = new MemoryFsSync();
  fs.loadFixture({
    '/ss/app/package.json': '{"main":"sub/main.js"}',
    '/ss/app/sub/main.js': '',
    '/ss/app/sub/node_modules/.package-lock.json': JSON.stringify({
      packages: { 'node_modules/rollup': { version: '4.63.1' } },
    }),
  });
  fs.symlinkSync('/ss/app/sub/main.js', '/ss/start.js');
  fs.symlinkSync('/ss/app/sub', '/alias');
  const view = linkView(fs);
  const prepare = createTwinPreparation(
    view,
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => undefined,
  );
  for (const entry of ['app', 'start.js', 'app/sub/main.js']) {
    const path = `/ss/${entry}`;
    expect(
      createModuleLoader(view, { cwd: '/ss' }).resolver.resolve(path, { fromFile: path, esm: true })
        .id,
    ).toBe('/ss/app/sub/main.js');
    expect.soft((await prepare('/ss', entry)).results).toHaveLength(1);
  }
  expect((await prepare('/alias')).results).toHaveLength(1);
});

it('keeps the nearer hint when an ancestor duplicates a version', async () => {
  const fs = new MemoryFsSync();
  const path = '/ss/app/node_modules/.package-lock.json';
  const lock = JSON.stringify({ packages: { 'node_modules/rollup': { version: '4.63.1' } } });
  fs.loadFixture({ [path]: lock, '/ss/node_modules/.package-lock.json': lock });
  const lookup = createTwinLookup(fs);
  const before = lookup('/ss/app');
  expect(before).toHaveLength(1);
  fs.writeFileSync(path, fs.readFileBytesSync(path));
  expect(lookup('/ss/app')[0]).not.toBe(before[0]);
});

it('takes no hint from a tree npm-client installed, whose substitutes are in place', () => {
  const fs = new MemoryFsSync();
  fs.loadFixture({
    '/ss/app/node_modules/.package-lock.json': JSON.stringify({
      packages: { 'node_modules/rollup': { version: '4.63.1' } },
    }),
  });
  const lookup = createTwinLookup(fs);
  expect(lookup('/ss/app')).toHaveLength(1);
  fs.loadFixture({ [installStampPath('/ss/app')]: '{}' });
  expect(lookup('/ss/app')).toEqual([]);
});

function rollupProject() {
  const fs = new MemoryFsSync();
  const child = { name: 'rollup', version: '4.63.1' };
  const config = JSON.stringify({
    origin: 'https://registry.test',
    base: 'https://proxy.test/npm',
  });
  fs.loadFixture({
    '/app/node_modules/.package-lock.json': JSON.stringify({
      packages: { 'node_modules/rollup': { version: child.version } },
    }),
  });
  const prepare = createTwinPreparation(
    fs,
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => config,
  );
  return { fs, child, prepare };
}

it('preserves an outstanding child failure through another load and remembers the new failure in place', async () => {
  const { child, prepare } = rollupProject();
  let attempts = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const handler = childTwinHandler(prepare);
  const route = { callerPid: 1 };
  const request = { cwd: '/app', ...child };
  let start!: () => void;
  let release!: (response: Response) => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const held = new Promise<Response>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal('fetch', async () => {
    if (++attempts === 1) {
      start();
      return held;
    }
    return new Response(null, { status: 503 });
  });
  try {
    const first = handler(request, route);
    await started;
    await vi.advanceTimersByTimeAsync(20_000);
    const token = await first;
    expect(typeof token).toBe('number');
    release(new Response(null, { status: 404 }));
    await vi.advanceTimersByTimeAsync(1);
    expect(await handler(request, route)).toMatchObject({
      results: [{ error: expect.stringContaining('503') }],
    });
    expect(await handler(token, route)).toMatchObject({
      results: [{ error: expect.stringContaining('missing-twin') }],
    });
    await expect(handler(token, route)).rejects.toThrow('unknown twin preparation');
    expect((await prepare('/app')).results[0]?.error).toContain('503');
    expect(attempts).toBe(2);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('stops a held preparation without shell diagnostics, preserving earlier writes and allowing retry', async () => {
  const { fs, prepare } = rollupProject();
  const controller = new AbortController();
  let calls = 0;
  let cancelled = false;
  let stderr = '';
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (++calls === 1) {
      init.signal?.addEventListener('abort', () => {
        cancelled = true;
      });
      controller.abort();
      await Promise.resolve();
    }
    return new Response(null, { status: 404 });
  });
  try {
    setSyncMirror(fs);
    const result = await runNoCoiProjectCommand(
      { project: { root: '/app' }, cwd: '/app', command: 'echo ok > out && node -e 1', env: {} },
      controller.signal,
      {
        fs,
        flush: async () => 'memory',
        effects: () => 'yes',
        onOutput: (text, stream) => {
          if (stream === 'stderr') stderr += text;
        },
        cancelTwins: prepare.cancel,
        prepareTwins: async (cwd, entry) => invocationTwins(await prepare(cwd, entry)),
      },
    );
    expect.soft(cancelled).toBe(true);
    expect.soft(stderr).toBe('');
    expect(result).toMatchObject({ status: 'cancelled', effects: { persistence: 'memory' } });
    expect(new TextDecoder().decode(fs.readFileBytesSync('/app/out'))).toBe('ok\n');
    await prepare('/app');
    expect(calls).toBe(2);
  } finally {
    resetSyncMirror();
    vi.unstubAllGlobals();
  }
});

it('an ordinary main costs no more store calls, and reads its source once', async () => {
  const fs = new ObservedFs();
  const { stats, reads } = fs;
  const found: string[] = [];
  const read = fs.readFileBytesSync.bind(fs);
  fs.readFileBytesSync = (path) => {
    const bytes = read(path);
    found.push(path);
    return bytes;
  };
  const file = '/ss/app/main.js';
  fs.loadFixture({ [file]: 'module.exports=42' });
  const prepare = createTwinPreparation(
    linkView(fs),
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => undefined,
  );
  const loader = createModuleLoader(fs, {
    cwd: '/ss',
    twinSubstitution: await invocationTwins(await prepare('/ss', file)),
  });
  expect(loader.resolver.resolve(file, { fromFile: file, esm: true }).id).toBe(file);
  expect(stats.filter((path) => path === file)).toEqual([file, file]);
  expect(stats.filter((path) => path.endsWith('/.package-lock.json'))).toHaveLength(3);
  expect(found).toEqual([file]);
  // The rest: one call for each package.json that is not there, a read as a stat.
  expect(stats.length + reads.length).toBeLessThanOrEqual(9);
});

it('parent exit aborts outstanding child delivery before flush and a fresh request can retry', async () => {
  const { fs, child, prepare } = rollupProject();
  let started!: (signal: AbortSignal) => void;
  const held = new Promise<AbortSignal>((resolve) => {
    started = resolve;
  });
  let calls = 0;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (++calls > 1) return new Response(null, { status: 404 });
    if (!init.signal) throw Error('no abort signal');
    started(init.signal);
    return new Promise<Response>(() => {});
  });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'process');
  try {
    setSyncMirror(fs);
    Object.defineProperty(globalThis, 'process', { configurable: true, value: riftyProcess });
    const load = prepare('/app', undefined, child);
    const signal = await held;
    const result = await runNoCoiProjectCommand(
      { project: { root: '/' }, cwd: '/', command: 'node -e 1', env: {} },
      new AbortController().signal,
      {
        fs,
        flush: async () => {
          expect(signal.aborted).toBe(true);
          return 'memory';
        },
        effects: () => 'no',
        onOutput: () => {},
        cancelTwins: prepare.cancel,
        prepareTwins: async (cwd, entry) => invocationTwins(await prepare(cwd, entry)),
      },
    );
    expect(result).toMatchObject({ status: 'exited', exitCode: 0 });
    expect((await load).results[0]?.error).toMatch(/abort/i);
    expect((await prepare('/app')).results[0]?.error).toContain('missing-twin');
    expect(calls).toBe(2);
  } finally {
    await prepare.cancel();
    if (original) Object.defineProperty(globalThis, 'process', original);
    resetSyncMirror();
    vi.unstubAllGlobals();
  }
});

it('one physical hidden lock retains its failure through linked and direct launch paths', async () => {
  const { fs } = rollupProject();
  fs.loadFixture({ '/app/main.js': '' });
  fs.symlinkSync('/app', '/alias');
  const config = JSON.stringify({
    origin: 'https://registry.test',
    base: 'https://proxy.test/npm',
  });
  const prepare = createTwinPreparation(
    linkView(fs),
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => config,
  );
  let hits = 0;
  vi.stubGlobal('fetch', async () => {
    hits++;
    return new Response(null, { status: 404 });
  });
  try {
    await prepare('/alias', 'main.js');
    await prepare('/alias');
    await prepare('/app');
    expect(hits).toBe(1);
    const lock = '/app/node_modules/.package-lock.json';
    fs.writeFileSync(lock, fs.readFileBytesSync(lock));
    await prepare('/alias');
    await prepare('/app');
    expect(hits).toBe(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('owner deadlines survive installed guest timers without holding the parent loop', async () => {
  const { fs, child } = rollupProject();
  const config = JSON.stringify({
    origin: 'https://registry.test',
    base: 'https://proxy.test/npm',
  });
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  vi.stubGlobal('fetch', async () => {
    start();
    return new Promise<Response>(() => {});
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  const platform = { fetch, setTimeout, clearTimeout };
  const before = activeRefs();
  installTimerGlobals();
  const host = captureTwinHost(platform);
  const prepare = createTwinPreparation(
    fs,
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => config,
    host,
  );
  const handler = childTwinHandler(prepare, host);
  try {
    const route = { callerPid: 1 };
    const load = handler({ cwd: '/app', ...child }, route);
    await started;
    expect(activeRefs()).toBe(before);
    await vi.advanceTimersByTimeAsync(20_000);
    const id = await load;
    expect(typeof id).toBe('number');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await handler(id, route)).toMatchObject({
      results: [{ error: expect.stringContaining('30000ms') }],
    });
  } finally {
    await prepare.cancel();
    for (const key of [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
    ])
      Object.defineProperty(globalThis, key, saved[key]!);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
