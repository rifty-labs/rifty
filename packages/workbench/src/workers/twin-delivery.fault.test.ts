import { readFileSync } from 'node:fs';
import { SyncRpcDispatcher } from '@riftydev/kernel';
import { computeIntegrity } from '@riftydev/npm-client';
import { loadTwinDelivery } from '@riftydev/npm-client/internal';
import { matchesBrowserTwin } from '@riftydev/shadow-registry/runtime';
import { type FsSync, OpfsFsSync } from '@riftydev/vfs';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { twinRegistry } from '../glue/registry-fetch.ts';
import { createGuestLayout } from './guest-layout.ts';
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
const root = '/projects/app/guest/twins';
const tarball = `${origin}/@rollup/wasm-node/-/wasm-node-4.70.1.tgz`;
function registry(urlInMetadata = tarball) {
  const fs = new MemoryFsSync();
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
  const open = (flush = async () => {}, route = base) =>
    createTwinDelivery({
      fs,
      cacheRoot: root,
      flush: async () => {
        await flush();
        return true;
      },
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
  breakIntegrity();
  await expect(ensure(request)).rejects.toThrow(/EINTEGRITY/);
  expect(fs.existsSync('/projects')).toBe(false);
});

it('refuses other origins before fetching a tarball', async () => {
  const { open, hits } = registry('https://other.test/file.tgz');
  await expect(open()(request)).rejects.toThrow(/registry URL/);
  expect(hits).toHaveLength(1);
});
it('requires a successful flush before releasing the root, even after a failed attempt', async () => {
  const { open, hits, disconnect } = registry();
  let blocked = true;
  const ensure = open(async () => {
    if (blocked) throw Error('quota');
  });
  await expect(ensure(request)).rejects.toThrow(/quota/);
  await expect(ensure(request)).rejects.toThrow(/quota/);
  blocked = false;
  const path = await ensure(request);
  expect(path).toContain('4.70.1');
  expect(hits).toHaveLength(2);
  disconnect();
  await expect(open(undefined, `${base}/other`)(request)).rejects.toThrow(/offline/);
});
it('ignores a torn tree and refuses mutations through links at public root /', async () => {
  const { open, fs, hits } = registry();
  const path = await open()(request);
  const marker = `${path.slice(0, -'package'.length)}.rifty-twin-ready.json`;
  fs.rmSync(marker, {});
  expect(await open()(request)).toBe(path);
  expect(hits).toHaveLength(4);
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
  const load = async () =>
    dispatcher.dispatch({ method: 'twin.ensure', payload: request }) as Promise<string>;
  return { open, load, authority };
}

it('reacquires a removed scratch cache on reuse of the project key', async () => {
  const { fetcher, hits } = registry();
  const { open, load, authority } = project(new MemoryFsSync(), fetcher);
  const first = open();
  const path = await load();
  await first();
  authority.rmSync('/projects/app', { recursive: true });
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

it('heals failed OPFS publication and ignores unrelated ledger entries, even past the sample', async () => {
  vi.stubGlobal(
    'FileSystemFileHandle',
    class {
      createSyncAccessHandle() {}
      createWritable() {}
    },
  );
  const directory = { getDirectoryHandle: async () => directory, removeEntry: async () => {} };
  let full = true;
  try {
    const fs = new OpfsFsSync(directory as unknown as FileSystemDirectoryHandle, {
      readFile: async () => {
        throw Error('unexpected disk read');
      },
      writeFile: async (path) => {
        if (path.startsWith('/other') || (full && path.endsWith('.wasm')))
          throw Error(`QuotaExceededError ${path}`);
      },
      rm: async () => {},
    });
    const { open, load, authority } = project(fs);
    const close = open();
    for (let i = 0; i < 25; i++) authority.writeFileSync(`/other${i}`, new Uint8Array([1]));
    expect((await fs.flush()).total).toBe(25);
    await expect(load()).rejects.toThrow(/^twin cache persistence failed$/);
    expect((await fs.flush()).total).toBe(25);
    full = false;
    const path = await load();
    expect(fs.existsSync(path)).toBe(true);
    expect((await fs.flush()).total).toBe(25);
    await close();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('joins publication before permitting project removal', async () => {
  let started!: () => void;
  let finish!: () => void;
  const writing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const disk = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { fetcher, fs } = registry();
  const session = createTwinDelivery({
    fs,
    cacheRoot: root,
    registry: twinRegistry(origin, base, fetcher),
    registryKey: base,
    async flush() {
      started();
      await disk;
      return true;
    },
  });
  const loading = expect(session.ensure(request)).rejects.toThrow(/abort|closed/i);
  await writing;
  const closing = session.close();
  const first = await Promise.race([
    closing.then(() => 'closed'),
    new Promise<string>((resolve) => setImmediate(() => resolve('pending'))),
  ]);
  finish();
  await Promise.all([loading, closing]);
  expect(first).toBe('pending');
});
