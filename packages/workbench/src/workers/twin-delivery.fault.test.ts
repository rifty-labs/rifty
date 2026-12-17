import { readFileSync } from 'node:fs';
import { computeIntegrity } from '@riftydev/npm-client';
import { loadTwinDelivery } from '@riftydev/npm-client/internal';
import { matchesBrowserTwin } from '@riftydev/shadow-registry/runtime';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { twinRegistry } from '../glue/registry-fetch.ts';
import { createGuestLayout } from './guest-layout.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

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
      flush,
      registry: twinRegistry(origin, route, fetcher),
      registryKey: JSON.stringify([origin, route]),
    });
  return {
    fs,
    open,
    hits,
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
  const [a, b] = await Promise.all([ensure(root, request), ensure(root, request)]);
  expect(a).toEqual(b);
  expect(hits).toHaveLength(2);
  disconnect();
  expect(await open()(root, request)).toEqual(a);
  expect(hits).toHaveLength(2);
  fs.writeFileSync(`${a}/dist/wasm-node/bindings_wasm_bg.wasm`, new Uint8Array([1]));
  await expect(open()(root, request)).rejects.toThrow(/offline/);
});
it('refuses invalid RPC input and corrupt tarballs before publication', async () => {
  const { open, hits, breakIntegrity, fs } = registry();
  const ensure = open();
  await expect(ensure(root, { name, version: '../../4.70.1' })).rejects.toThrow();
  await expect(ensure(root, { name: 'other', version })).rejects.toThrow();
  expect(hits).toEqual([]);
  breakIntegrity();
  await expect(ensure(root, request)).rejects.toThrow(/EINTEGRITY/);
  expect(fs.existsSync('/projects')).toBe(false);
});

it('refuses other origins before fetching a tarball', async () => {
  const { open, hits } = registry('https://other.test/file.tgz');
  await expect(open()(root, request)).rejects.toThrow(/registry URL/);
  expect(hits).toHaveLength(1);
});
it('requires a successful flush before releasing the root, even after a failed attempt', async () => {
  const { open, hits, disconnect } = registry();
  let blocked = true;
  const ensure = open(async () => {
    if (blocked) throw Error('quota');
  });
  await expect(ensure(root, request)).rejects.toThrow(/quota/);
  await expect(ensure(root, request)).rejects.toThrow(/quota/);
  blocked = false;
  const path = await ensure(root, request);
  expect(path).toContain('4.70.1');
  expect(hits).toHaveLength(2);
  disconnect();
  await expect(open(undefined, `${base}/other`)(root, request)).rejects.toThrow(/offline/);
});
it('ignores a torn tree and refuses mutations through links at public root /', async () => {
  const { open, fs, hits } = registry();
  const path = await open()(root, request);
  const marker = `${path.slice(0, -'package'.length)}.rifty-twin-ready.json`;
  fs.rmSync(marker, {});
  expect(await open()(root, request)).toBe(path);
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
