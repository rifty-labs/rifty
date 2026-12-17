import { loadTwinDelivery } from '@riftydev/npm-client/internal';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { createTwinLookup, createTwinPreparation } from './no-coi-install-context.ts';
import { invocationTwins } from './no-coi-invocation-scope.ts';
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
      packages: { 'node_modules/rollup': { version: '4.63.1' } },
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
    const failed = await prepare('/app');
    expect(failed.results[0]?.error).toContain('missing-twin');
    expect(await prepare('/app', undefined, true)).toEqual(failed);
    expect(attempts).toBe(1);
    await prepare('/app');
    expect(attempts).toBe(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
