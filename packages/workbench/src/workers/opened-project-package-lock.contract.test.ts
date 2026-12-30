/** The install of an opened project takes `package-lock=false` of `.npmrc` as `npm install` does. */
import { readFile } from 'node:fs/promises';
import { registerBuiltins } from '@riftydev/io';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { readInstalledLock } from '@riftydev/shadow-registry/runtime/common';
import { createMemoryFs, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createProxiedRegistryClient } from '../glue/registry-fetch.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { installToolchainPackages } from './no-coi-toolchain-install.ts';
import { createOwnerPackageState } from './owner-package-state.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';

// As every worker entry does.
registerBuiltins([baseBuiltins]);

const ROOT = '/work/project';
const registryUrl = 'https://host.test/npm-registry';
const manifest = '{"name":"app","version":"1.0.0","dependencies":{"ms":"2.0.0"}}\n';
/** One npm would replace: it has no `ms`. */
const STALE =
  '{"name":"app","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"app","version":"1.0.0"}}}\n';
const fixtures = new URL('../../../../tests/integration/fixtures/registry/', import.meta.url);

beforeEach(async () => {
  const bytes = new Uint8Array(await readFile(new URL('ms-2.0.0.tgz', fixtures)));
  vi.stubGlobal('fetch', async (input: string) => {
    const { host, pathname } = new URL(input, 'https://page.test');
    if (pathname.endsWith('.tgz')) return new Response(bytes.slice());
    const dist = { tarball: `https://${host}${pathname}/-/ms-2.0.0.tgz` };
    const versions = { '2.0.0': { name: 'ms', version: '2.0.0', dist } };
    return Response.json({ name: 'ms', 'dist-tags': { latest: '2.0.0' }, versions });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetSyncMirror();
});

const CASES = [
  ['no lock', null, 'package-lock=false\n', false],
  ['a lock npm would replace', STALE, 'package-lock=false\n', STALE],
  ['control: without the setting', STALE, '', true],
] as const;

it.each(CASES)('COI: opening a project, %s', async (_name, lock, npmrc, after) => {
  const pair = createMemoryFs();
  const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(pair.fsSync, {
    ownerEpoch: 'opened-project-package-lock',
    initialRoots: ['/'],
  });
  setSyncMirror(authority, { async: pair.vfs });
  const write = (path: string, text: string) => {
    authority.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    authority.writeFileSync(path, new TextEncoder().encode(text));
  };
  write(`${ROOT}/package.json`, manifest);
  write(`${ROOT}/.npmrc`, npmrc);
  if (lock !== null) write(`${ROOT}/package-lock.json`, lock);
  const config = {
    cfg: {
      runtime: 'vite' as const,
      root: ROOT,
      port: 5173,
      entryPath: `${ROOT}/main.ts`,
      packageName: 'app',
      packageVersion: '1.0.0',
      installDeps: { ms: '2.0.0' },
      packageJson: manifest,
      seedFiles: {},
    },
    ...{ templateId: 'lock', slug: 'lock', fromScratch: true },
  };
  const state = createOwnerPackageState({
    initial: config,
    primeInitialPrefetch: true,
    vfs: new SyncMirrorVfs(),
    fsSync: authority,
    installStampClaims,
    flush: async () => ({ failures: [], total: 0 }),
    nodeWorkerRuntimeEnv: {},
    log: () => {},
    registry: createProxiedRegistryClient({ proxyPrefix: registryUrl }),
    resolverUrl: () => undefined,
    resolverBundleBaseUrl: () => undefined,
    resolverPin: () => undefined,
  });
  await state.activateAndEnsure(config);
  await state.quiesce();
  expect(authority.existsSync(`${ROOT}/node_modules/ms/package.json`)).toBe(true);
  const text = authority.existsSync(`${ROOT}/package-lock.json`)
    ? new TextDecoder().decode(authority.readFileBytesSync(`${ROOT}/package-lock.json`))
    : false;
  if (after === true) expect(text).toContain('"node_modules/ms"');
  else expect(text).toBe(after);
});

it.each(CASES)('no-COI: toolchain.install, %s', async (_name, lock, npmrc, after) => {
  const { vfs, fsSync } = createMemoryFs();
  setSyncMirror(fsSync, { async: vfs });
  await vfs.mkdir(ROOT, { recursive: true });
  await vfs.writeFile(`${ROOT}/package.json`, manifest);
  await vfs.writeFile(`${ROOT}/.npmrc`, npmrc);
  if (lock !== null) await vfs.writeFile(`${ROOT}/package-lock.json`, lock);
  await installToolchainPackages({ cwd: ROOT, registryUrl }, new SyncMirrorVfs());
  expect(await vfs.exists(`${ROOT}/node_modules/ms/package.json`)).toBe(true);
  const path = `${ROOT}/package-lock.json`;
  const text = (await vfs.exists(path)) ? await vfs.readFileText(path) : false;
  if (after === true) expect(text).toContain('"node_modules/ms"');
  else expect(text).toBe(after);
});

it('no-COI: a lock that is no JSON is not read, and a later open knows the tree', async () => {
  const { vfs, fsSync } = createMemoryFs();
  setSyncMirror(fsSync, { async: vfs });
  await vfs.mkdir(ROOT, { recursive: true });
  await vfs.writeFile(`${ROOT}/package.json`, manifest);
  await vfs.writeFile(`${ROOT}/.npmrc`, 'package-lock=false\n');
  await vfs.writeFile(`${ROOT}/package-lock.json`, '{"name":');
  await installToolchainPackages({ cwd: ROOT, registryUrl }, new SyncMirrorVfs());
  expect(await vfs.readFileText(`${ROOT}/package-lock.json`)).toBe('{"name":');
  const read = (path: string) => (fsSync.existsSync(path) ? fsSync.readFileBytesSync(path) : null);
  const installed = JSON.parse(new TextDecoder().decode(readInstalledLock(ROOT, read)!));
  expect(installed.packages).toHaveProperty(['node_modules/ms']);
});
