import { readFileSync } from 'node:fs';
import { computeIntegrity } from '@riftydev/npm-client';
import { loadTwinDelivery } from '@riftydev/npm-client/internal';
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync, linkView, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { createTwinLookup, createTwinPreparation } from './no-coi-install-context.ts';
import { invocationTwins } from './no-coi-invocation-scope.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import { TWIN_CACHE_PREFIX, createNoCoiProjectFs } from './no-coi-project-fs.ts';

it('only stats unique Node lookup roots and rereads changed hidden locks', () => {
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
  }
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
    async () => undefined,
    () => undefined,
  );
  const loader = async (cwd: string) =>
    createModuleLoader(fs, { cwd, twinSubstitution: invocationTwins(await prepare(cwd)) });
  const active = await loader('/app');
  expect(active.require(`${root}/nested/dist/native.js`)).toBe(42);
  expect(() => active.require(script)).toThrow(
    /rollup@4.63.1.delivery.*no connected HTTP registry/,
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

it('a repeat ask sees the original failure even if delivery settled between SW requests', async () => {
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
    async () => undefined,
    () => config,
  );
  let attempts = 0;
  vi.stubGlobal('fetch', async () => {
    attempts++;
    return new Response(null, { status: 404 });
  });
  try {
    const child = { name: 'rollup', version: '4.63.1', resume: false };
    const failed = await prepare('/app', undefined, child);
    expect(failed.results).toHaveLength(1);
    expect(failed.results[0]?.error).toContain('missing-twin');
    expect(await prepare('/app', undefined, { ...child, resume: true })).toEqual(failed);
    expect(attempts).toBe(1);
    await prepare('/app', undefined, child);
    expect(attempts).toBe(2);
    await prepare('/app');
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
      twinSubstitution: invocationTwins(await prepare('/app')),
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
