import { readFileSync } from 'node:fs';
import { SyncRpcDispatcher } from '@riftydev/kernel';
import { computeIntegrity } from '@riftydev/npm-client';
import { loadTwinDelivery } from '@riftydev/npm-client/internal';
import { checkedRuntimeFsFlush, handleWorkerFsRequest } from '@riftydev/runtime-js/internal';
import { matchesBrowserTwin } from '@riftydev/shadow-registry/runtime';
import { type FsSync, OpfsFsSync, dirname } from '@riftydev/vfs';
import { MemoryFsSync, linkView, resetSyncMirror } from '@riftydev/vfs/internal';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { twinRegistry } from '../glue/registry-fetch.ts';
import { createGuestLayout } from './guest-layout.ts';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { captureTwinHost } from './no-coi-install-context.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import { TWIN_CACHE_PREFIX, createNoCoiProjectFs } from './no-coi-project-fs.ts';
import { createTwinPreparation } from './no-coi-twin-preparation.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';
import { installProjectTwins } from './workbench-owner-child-vfs.ts';

const { BROWSER_TWINS, createTwinDelivery } = await loadTwinDelivery();

it('admits every browser redirect through aliases and type markers', () => {
  for (const rule of BROWSER_TWINS) {
    for (const subpath of Object.keys(rule.redirects)) {
      const path = `/project/node_modules/alias/${subpath}`;
      expect(matchesBrowserTwin(path, rule.packageName)).toBe(true);
      expect(matchesBrowserTwin(path, undefined)).toBe(true);
      expect(matchesBrowserTwin(path, 'unrelated')).toBe(false);
    }
  }
});

const bytes = new Uint8Array(
  readFileSync(
    new URL(
      '../../../../tests/integration/fixtures/registry/vite-trees/wasm-node-4.70.1.tgz',
      import.meta.url,
    ),
  ),
);
const name = '@rollup/wasm-node';
const version = '4.70.1';
const origin = 'https://registry.test';
const base = 'https://proxy.test/npm';
const request = { name, version };
const root = '/projects/app';
const tarball = `${origin}/@rollup/wasm-node/-/wasm-node-4.70.1.tgz`;
function registry(urlInMetadata = tarball) {
  const fs = new MemoryFsSync();
  fs.mkdirSync(root, { recursive: true });
  const hits: string[] = [];
  let corrupt = false;
  let offline = false;
  const fetcher = async (url: string, init?: RequestInit) => {
    hits.push(url);
    expect(init).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    if (offline) throw Error('offline');
    if (url === base + tarball.slice(origin.length))
      return new Response(corrupt ? bytes.slice(100) : bytes);
    expect(decodeURIComponent(url)).toEqual(`${base}/${name}`);
    return Response.json({
      name,
      versions: {
        [version]: {
          name,
          version,
          dist: { tarball: urlInMetadata, integrity: await computeIntegrity(bytes) },
        },
      },
    });
  };
  const open = (route = base) =>
    createTwinDelivery({
      fs,
      cachePrefix: `${root}/.twin+`,
      registry: twinRegistry(origin, route, fetcher),
      registryKey: JSON.stringify([origin, route]),
    }).ensure;
  return {
    fs,
    open,
    hits,
    fetcher,
    breakIntegrity: () => {
      corrupt = true;
    },
    disconnect: () => {
      offline = true;
    },
  };
}

it('shares one cold load and revalidates persisted content offline', async () => {
  const { fs, open, hits, disconnect } = registry();
  const ensure = open();
  const [a, b] = await Promise.all([ensure(request), ensure(request)]);
  expect(a).toEqual(b);
  expect(hits).toHaveLength(2);
  disconnect();
  expect(await open()(request)).toEqual(a);
  expect(hits).toHaveLength(2);
  fs.writeFileSync(`${a}/dist/wasm-node/bindings_wasm_bg.wasm`, new Uint8Array([1]));
  await expect(open()(request)).rejects.toThrow(/offline/);
});
it('refuses invalid RPC input and corrupt tarballs before publication', async () => {
  const { open, hits, breakIntegrity, fs } = registry();
  const ensure = open();
  await expect(ensure({ name, version: '../../4.70.1' })).rejects.toThrow();
  await expect(ensure({ name: 'other', version })).rejects.toThrow();
  expect(hits).toEqual([]);
  expect(fs.readdirSync(root)).toEqual([]);
  breakIntegrity();
  await expect(ensure(request)).rejects.toThrow(/EINTEGRITY/);
  // Only the empty version directory may survive an invalid archive.
  const entries = fs.readdirSync(root);
  expect(entries).toHaveLength(1);
  expect(fs.readdirSync(`${root}/${entries[0]?.name}`)).toEqual([]);
});

it('refuses other origins before fetching a tarball', async () => {
  const { open, hits } = registry('https://other.test/file.tgz');
  await expect(open()(request)).rejects.toThrow(/registry URL/);
  expect(hits).toHaveLength(1);
});
it('keeps the cache of one registry route from another', async () => {
  const { open, hits, disconnect } = registry();
  expect(await open()(request)).toContain('4.70.1');
  expect(hits).toHaveLength(2);
  disconnect();
  await expect(open(`${base}/other`)(request)).rejects.toThrow(/offline/);
});
it('ignores a torn tree and refuses mutations through links at public root /', async () => {
  const { open, fs, hits } = registry();
  const path = await open()(request);
  const marker = `${path.slice(0, -'package'.length)}.rifty-twin-ready.json`;
  const entryFile = `${path}/dist/native.js`;
  const whole = fs.readFileBytesSync(entryFile);
  // Each as a write cut short leaves it: no receipt, a file missing, a file torn.
  for (const [i, tear] of [
    () => fs.rmSync(marker, {}),
    () => fs.rmSync(entryFile, {}),
    () => fs.writeFileSync(entryFile, whole.slice(0, 10)),
  ].entries()) {
    tear();
    expect(await open()(request)).toBe(path);
    expect(hits).toHaveLength(4 + 2 * i);
    expect(fs.readFileBytesSync(entryFile)).toEqual(whole);
  }
  fs.mkdirSync('/projects/app/tree', { recursive: true });
  const store = new ProjectTerminalFsSync(fs, createGuestLayout('/', '/projects/app/tree'));
  const view = linkView(store);
  const guest = '/.rifty/twins/rollup/node_modules/@rollup/wasm-node';
  store.mountTwin(guest, path);
  view.symlinkSync(guest, '/alias');
  const entry = '/alias/dist/native.js';
  expect(view.readFileBytesSync(entry)).toEqual(fs.readFileBytesSync(`${path}/dist/native.js`));
  for (const change of [
    () => view.writeFileSync(entry, bytes),
    () => view.mkdirSync('/alias/new', {}),
    () => view.rmSync(entry, {}),
    () => view.chmodSync(entry, 0o600),
    () => view.renameSync(entry, '/new'),
    () => view.copyFileSync(entry, '/alias/copy'),
    () => view.symlinkSync('/target', '/alias/link'),
  ])
    expect(change).toThrow(expect.objectContaining({ code: 'EROFS' }));
});

function project(fs: FsSync, fetcher = registry().fetcher) {
  const { authority } = createOwnerVfsAuthorityComposition(fs);
  const dispatcher = new SyncRpcDispatcher();
  const open = () =>
    installProjectTwins(
      dispatcher,
      '/projects/app/tree',
      authority,
      {
        mode: 'registry',
        registryOrigin: origin,
        registryUrl: base,
      },
      fetcher,
    );
  const load = async (payload = request) =>
    dispatcher.dispatch({ method: 'twin.ensure', payload }) as Promise<string>;
  return { open, load, authority };
}

it('reacquires a removed scratch cache on reuse of the project key', async () => {
  const { fetcher, hits } = registry();
  const { open, load, authority } = project(new MemoryFsSync(), fetcher);
  authority.mkdirSync('/projects/app/tree', { recursive: true });
  const first = open();
  const path = await load();
  expect(dirname(dirname(path))).toBe(root);
  const guest = new ProjectTerminalFsSync(
    authority,
    createGuestLayout('/home/project', '/projects/app/tree'),
  );
  expect(guest.readdirSync('/home/project/..').map((e) => e.name)).not.toContain(
    dirname(path).split('/').at(-1),
  );
  await first();
  authority.rmSync('/projects/app', { recursive: true });
  expect(authority.existsSync(path)).toBe(false);
  authority.mkdirSync('/projects/app/tree', { recursive: true });
  const second = open();
  expect(await load()).toBe(path);
  expect(authority.existsSync(path)).toBe(true);
  expect(hits).toHaveLength(4);
  await second();
});

it('closes during a cold download without recreating a deleted project', async () => {
  const { fetcher } = registry();
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { open, load, authority } = project(new MemoryFsSync(), async (url, init) => {
    if (url.endsWith('.tgz')) {
      start();
      await paused;
    }
    return fetcher(url, init);
  });
  authority.mkdirSync('/projects/app/tree', { recursive: true });
  const close = open();
  const loading = expect(load()).rejects.toThrow(/abort|closed/i);
  await started;
  await close();
  authority.rmSync('/projects/app', { recursive: true });
  release();
  await loading;
  expect(authority.existsSync('/projects/app')).toBe(false);
  await expect(load()).rejects.toThrow(/no handler/);
});

it('gives the package past failed OPFS writes, its own and unrelated ones', async () => {
  vi.stubGlobal(
    'FileSystemFileHandle',
    class {
      createSyncAccessHandle() {}
      createWritable() {}
    },
  );
  const directory = { getDirectoryHandle: async () => directory, removeEntry: async () => {} };
  try {
    const fs = new OpfsFsSync(directory as unknown as FileSystemDirectoryHandle, {
      readFile: async () => {
        throw Error('unexpected disk read');
      },
      writeFile: async (path) => {
        if (path.startsWith('/other') || path.endsWith('.wasm'))
          throw Error(`QuotaExceededError ${path}`);
      },
      rm: async () => {},
    });
    fs.mkdirSync('/projects/app/tree', { recursive: true });
    const { open, load, authority } = project(fs);
    const close = open();
    for (let i = 0; i < 25; i++) authority.writeFileSync(`/other${i}`, new Uint8Array([1]));
    expect((await fs.flush()).total).toBe(25);
    const path = await load();
    expect(
      fs.readFileBytesSync(`${path}/dist/wasm-node/bindings_wasm_bg.wasm`).length,
    ).toBeGreaterThan(0);
    const report = await fs.flush();
    expect(report.total).toBeGreaterThan(25);
    expect(report.anyFailure?.((failed) => failed.startsWith(dirname(path)))).toBe(true);
    await close();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('loads without AbortSignal.any at the browser floor', async () => {
  vi.stubGlobal('AbortSignal', { timeout: AbortSignal.timeout.bind(AbortSignal) });
  try {
    const { open } = registry();
    await expect(open()(request)).resolves.toContain(version);
  } finally {
    vi.unstubAllGlobals();
  }
});

function perFileOpfs(full: () => boolean) {
  const dirs = new Set<string>();
  class Directory {
    constructor(readonly path: string) {}
    async getDirectoryHandle(name: string, options: { create: boolean }) {
      const child = `${this.path}/${name}`;
      if (!dirs.has(child)) {
        if (!options.create) throw new DOMException('missing', 'NotFoundError');
        if (full()) throw new DOMException('full', 'QuotaExceededError');
        dirs.add(child);
      }
      return new Directory(child);
    }
    async removeEntry(name: string) {
      if (!dirs.delete(`${this.path}/${name}`)) throw new DOMException('missing', 'NotFoundError');
    }
  }
  vi.stubGlobal(
    'FileSystemFileHandle',
    class {
      createSyncAccessHandle() {}
      createWritable() {}
    },
  );
  return new OpfsFsSync(new Directory('') as unknown as FileSystemDirectoryHandle, {
    readFile: async () => {
      throw Error('unexpected disk read');
    },
    writeFile: async (path) => {
      if (!dirs.has(dirname(path))) throw new DOMException('missing', 'NotFoundError');
    },
    rm: async () => {},
  });
}

it.each(
  ['replica', 'per-file'].flatMap((layout) =>
    ['retry', 'reopen'].map((mode) => ({ layout, mode })),
  ),
)('keeps guest writes clean across $layout quota failure and $mode', async ({ layout, mode }) => {
  let full = false;
  const batches: string[][] = [];
  const { fetcher, hits } = registry();
  try {
    const replica =
      layout === 'replica'
        ? await installOpfsFs(
            nativeReplica((step) => {
              if (full && step === 'segment.write')
                throw new DOMException('full', 'QuotaExceededError');
            }, batches),
            { layout: 'replica' },
          )
        : undefined;
    const fs = replica?.fsSync ?? perFileOpfs(() => full);
    const tree = '/projects/app/tree';
    fs.mkdirSync(`${tree}/node_modules`, { recursive: true });
    fs.writeFileSync(`${tree}/data.db`, new Uint8Array([123]));
    expect((await fs.flush()).total).toBe(0);
    batches.length = 0;
    const { open, load } = project(fs, fetcher);
    let close = open();
    full = true;
    const path = await load();
    if (mode === 'reopen') {
      await close();
      close = open();
    }
    expect(await load()).toBe(path);
    expect(hits).toHaveLength(2);
    const lost = await fs.flush();
    expect(lost.total).toBeGreaterThan(0);
    expect(lost.anyFailure?.((failed) => !`${failed}/`.startsWith(`${dirname(path)}/`))).toBe(
      false,
    );
    await fs.syncFile(`${tree}/data.db`);
    expect(fs.isPersistenceClean(`${tree}/node_modules`)).toBe(true);
    expect(fs.existsSync(`${root}/guest`)).toBe(false);
    if (replica) expectVersionPaths(batches, dirname(path));
    full = false;
    const guest = new ProjectTerminalFsSync(fs, createGuestLayout('/home/project', tree));
    guest.writeFileSync('/tmp/guest-data', new Uint8Array([42]));
    await guest.syncFile('/tmp/guest-data');
    expect(fs.isPersistenceClean(`${root}/guest/tmp`)).toBe(true);
    expect(guest.readFileBytesSync('/tmp/guest-data')).toEqual(new Uint8Array([42]));
    // As any file the disk refused: reported until written again, by the download of a later session.
    const later = await fs.flush();
    expect(later.total).toBe(lost.total);
    expect(later.anyFailure?.((failed) => !`${failed}/`.startsWith(`${dirname(path)}/`))).toBe(
      false,
    );
    await close();
    fs.closeAll();
  } finally {
    resetSyncMirror();
    vi.unstubAllGlobals();
  }
});

// ADR-0614 correction 2026-12-29: the cache does not decide whether a program gets its package.
describe('delivery beside the disk', () => {
  const tree = '/projects/app/tree';
  const opened = async (step: (name: string) => unknown, batches: string[][] = []) => {
    const directory = nativeReplica(step as (name: string) => void, batches);
    const reopen = async () => {
      const { fsSync } = await installOpfsFs(directory, { layout: 'replica' });
      return fsSync;
    };
    const fs = await reopen();
    fs.mkdirSync(tree, { recursive: true });
    expect((await fs.flush()).total).toBe(0);
    return { fs, reopen };
  };
  const native = (fs: FsSync, path: string) => fs.readFileBytesSync(`${path}/dist/native.js`);
  afterEach(() => {
    resetSyncMirror();
    vi.unstubAllGlobals();
  });

  it('gives the package while the disk is slow; the cache is written later', async () => {
    let slow = false;
    let go!: () => void;
    const disk = new Promise<void>((resolve) => {
      go = resolve;
    });
    const { fs, reopen } = await opened((step) => (slow && step === 'segment.write' ? disk : null));
    const { fetcher, hits, disconnect } = registry();
    slow = true;
    const { open, load } = project(fs, fetcher);
    const close = open();
    const path = await load();
    const bytes = native(fs, path);
    expect(bytes.length).toBeGreaterThan(0);
    go();
    expect((await fs.flush()).total).toBe(0);
    await close();
    fs.closeAll();
    disconnect();
    const later = await reopen();
    const offline = project(later, fetcher);
    const stop = offline.open();
    expect(await offline.load()).toBe(path);
    expect(native(later, path)).toEqual(bytes);
    expect(hits).toHaveLength(2);
    await stop();
    later.closeAll();
  });

  it('downloads again after the page ended in the middle of the write', async () => {
    let ended = false;
    let written!: () => void;
    const segment = new Promise<void>((resolve) => {
      written = resolve;
    });
    const { fs, reopen } = await opened((step) => {
      if (!ended || step !== 'head.write') return;
      written();
      return new Promise(() => {});
    });
    const { fetcher, hits } = registry();
    ended = true;
    const first = project(fs, fetcher);
    first.open();
    const path = await first.load();
    expect(hits).toHaveLength(2);
    // Its segment is on the disk and nothing names it: the page is gone here.
    await segment;
    resetSyncMirror();
    ended = false;
    const later = await reopen();
    expect(later.existsSync(path)).toBe(false);
    const again = project(later, fetcher);
    const stop = again.open();
    expect(await again.load()).toBe(path);
    expect(hits).toHaveLength(4);
    expect((await later.flush()).total).toBe(0);
    await stop();
    later.closeAll();
  });

  it('gives the package with the disk full; the durability report says so', async () => {
    let full = false;
    const { fs } = await opened((step) => {
      if (full && step === 'segment.write') throw new DOMException('full', 'QuotaExceededError');
    });
    const { open, load } = project(fs);
    const close = open();
    full = true;
    const path = await load();
    expect(native(fs, path).length).toBeGreaterThan(0);
    const report = await fs.flush();
    expect(report.total).toBeGreaterThan(0);
    expect(report.anyFailure?.((failed) => failed.startsWith(dirname(path)))).toBe(true);
    expect(JSON.stringify(report.failures.map((failure) => failure.message))).toContain('full');
    await close();
    fs.closeAll();
  });
});

function expectVersionPaths(batches: string[][], versionDir: string) {
  expect(batches[0]).toContain(versionDir);
  for (const paths of batches) {
    // Setup and cleanup replace the directory. Publication commits the receipt inside it.
    if (!paths.includes(versionDir))
      expect(paths).toContain(`${versionDir}/.rifty-twin-ready.json`);
    expect(
      paths.filter((path) => path !== versionDir && !path.startsWith(`${versionDir}/`)),
    ).toEqual([]);
  }
  batches.length = 0;
}

const steps = ['segment', 'head'].flatMap((file) =>
  ['handle', 'open', 'write', 'close', 'committed'].map((op) => `${file}.${op}`),
);
it.each(steps)(
  'keeps the saved sibling and the project past a cache write that fails at %s; a later session saves it',
  async (step) => {
    const pending: string[] = [];
    const batches: string[][] = [];
    const directory = nativeReplica((at) => {
      if (pending[0] !== at) return;
      pending.shift();
      throw new DOMException('full', 'QuotaExceededError');
    }, batches);
    const other = { name, version: '4.63.2' };
    const data = new Uint8Array(
      readFileSync(
        new URL(
          '../../../../tests/integration/fixtures/registry/rollup-companions/packages/rollup-wasm-node-4.63.2.tgz',
          import.meta.url,
        ),
      ),
    );
    const { fetcher, disconnect } = registry();
    let second = false;
    const either = async (url: string, init?: RequestInit) => {
      if (!second) return fetcher(url, init);
      if (url.endsWith('.tgz')) return new Response(data);
      const dist = {
        tarball: tarball.replace(version, other.version),
        integrity: await computeIntegrity(data),
      };
      return Response.json({ name, versions: { [other.version]: { ...other, dist } } });
    };
    try {
      const { fsSync, vfs } = await installOpfsFs(directory, { layout: 'replica' });
      const tree = '/projects/app/tree';
      const db = `${tree}/data.db`;
      const modules = `${tree}/node_modules`;
      fsSync.mkdirSync(modules, { recursive: true });
      const bytes = new Uint8Array([123]);
      fsSync.writeFileSync(db, bytes);
      expect((await fsSync.flush()).total).toBe(0);
      batches.length = 0;
      const { open, load } = project(fsSync, either);
      const close = open();
      const first = await load();
      expect((await fsSync.flush()).total).toBe(0);
      expect(dirname(dirname(first))).toBe(root);
      expectVersionPaths(batches, dirname(first));
      second = true;
      pending.push(step);
      const lost = await load(other);
      const report = await fsSync.flush();
      expect(pending).toEqual([]);
      expect(fsSync.existsSync(`${lost}/dist/native.js`)).toBe(true);
      expect(await vfs.readFile(db)).toEqual(bytes);
      await expect.soft(Promise.resolve(fsSync.syncFile(db))).resolves.toBeUndefined();
      expect.soft(fsSync.isPersistenceClean(modules)).toBe(true);
      // A fault before native write has no segment header. Check the full ledger too.
      expect(report.total).toBeGreaterThan(0);
      expect(report.anyFailure?.((path) => !`${path}/`.startsWith(`${dirname(lost)}/`))).toBe(
        false,
      );
      expect(await vfs.exists(first)).toBe(true);
      await close();
      fsSync.closeAll();

      const next = await installOpfsFs(directory, { layout: 'replica' });
      const session = project(next.fsSync, either);
      const stop = session.open();
      expect(await session.load(other)).toBe(lost);
      expect((await next.fsSync.flush()).total).toBe(0);
      await stop();
      next.fsSync.closeAll();

      disconnect();
      second = false;
      const last = await installOpfsFs(directory, { layout: 'replica' });
      const offline = project(last.fsSync, fetcher);
      const end = offline.open();
      batches.length = 0;
      expect(await offline.load()).toBe(first);
      expect(await offline.load(other)).toBe(lost);
      expect(batches).toEqual([]);
      await end();
      last.fsSync.closeAll();
    } finally {
      resetSyncMirror();
      vi.unstubAllGlobals();
    }
  },
);

it.each(['stall', 'metadata', 'tarball'] as const)(
  'bounds twin %s waits by progress and npm fetch-timeout per request',
  async (phase) => {
    vi.useFakeTimers();
    let begin!: () => void;
    const started = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const { fs, fetcher } = registry();
    const session = createTwinDelivery({
      fs,
      cachePrefix: `${root}/.twin+`,
      registryKey: base,
      registry: twinRegistry(origin, base, async (url, init) => {
        if (phase === 'tarball' && !url.endsWith('.tgz')) {
          const body = await fetcher(url, init);
          begin();
          await new Promise((resolve) => setTimeout(resolve, 20_000));
          return body;
        }
        begin();
        let tick: ReturnType<typeof setInterval>;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1]));
              if (phase !== 'stall')
                tick = setInterval(() => controller.enqueue(new Uint8Array([1])), 20_000);
            },
            cancel() {
              clearInterval(tick);
            },
          }),
        );
      }),
    });
    try {
      let settled = false;
      const attempt = session.ensure(request).catch((error: unknown) => {
        settled = true;
        return String(error);
      });
      await started;
      const end = phase === 'stall' ? 30_000 : phase === 'metadata' ? 300_000 : 320_000;
      await vi.advanceTimersByTimeAsync(end - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(await attempt).toContain(
        phase === 'stall' ? 'no body progress for 30000ms' : 'twin download timed out',
      );
    } finally {
      await session.close();
      vi.useRealTimers();
    }
  },
);

it('keeps private SDK quota failures out of guest receipts and sees guest failures beyond the sample', async () => {
  let full = true;
  const raw = perFileOpfs(() => full);
  const { fs } = createNoCoiProjectFs(raw);
  const flush = fs.flush;
  try {
    for (let i = 0; i < 21; i++) raw.mkdirSync(TWIN_CACHE_PREFIX + i, {});
    expect((await raw.flush()).total).toBe(21);
    full = false;
    const command = await runNoCoiProjectCommand(
      { project: { root: '/' }, cwd: '/', command: 'echo hello', env: {} },
      new AbortController().signal,
      { fs, flush: () => checkedRuntimeFsFlush(flush), effects: () => 'no', onOutput: () => {} },
    );
    expect.soft(command).toMatchObject({ status: 'exited', exitCode: 0 });
    const mkdir = (path: string) =>
      handleWorkerFsRequest({ op: 'mkdir', id: 1, path }, { fs, flush, invalidate: () => {} });
    expect.soft((await mkdir('/good')).ok).toBe(true);
    full = true;
    expect((await mkdir('/bad')).ok).toBe(false);
    expect((await raw.flush()).total).toBe(22);
  } finally {
    raw.closeAll();
    vi.unstubAllGlobals();
  }
});

it('uses the owner clock and fetch through archive extraction after guest globals change', async () => {
  const { fs, fetcher, hits } = registry();
  fs.loadFixture({
    '/app/node_modules/.package-lock.json': JSON.stringify({
      packages: { 'node_modules/rollup': { version } },
    }),
  });
  vi.stubGlobal('fetch', fetcher);
  const host = captureTwinHost();
  const prepare = createTwinPreparation(
    fs,
    fs,
    TWIN_CACHE_PREFIX,
    () => JSON.stringify({ origin, base }),
    host,
  );
  const guest = () => {
    throw Error('owner called guest global');
  };
  try {
    vi.stubGlobal('setTimeout', guest);
    vi.stubGlobal('fetch', guest);
    const ready = await prepare('/app');
    expect(ready.results[0]?.error).toBeUndefined();
    expect(ready.results[0]?.root).toContain(TWIN_CACHE_PREFIX);
    expect(hits).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
