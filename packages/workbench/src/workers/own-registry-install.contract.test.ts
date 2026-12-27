import { readFile } from 'node:fs/promises';
/** The installs nobody typed ask the registry of `.npmrc` too, and the resolver nothing. */
import { registerBuiltins } from '@riftydev/io';
import { RIFTY_ACCOUNT } from '@riftydev/runtime-js/internal';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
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
const NPMRC = 'registry=https://own.test/\n//own.test/:_authToken=npm_S3cret\n';
const manifest = '{"name":"app","version":"1.0.0","dependencies":{"ms":"2.0.0"}}\n';
const fixtures = new URL('../../../../tests/integration/fixtures/registry/', import.meta.url);
let asked: string[];

beforeEach(async () => {
  asked = [];
  const bytes = new Uint8Array(await readFile(new URL('ms-2.0.0.tgz', fixtures)));
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const { host, pathname } = new URL(input, 'https://page.test');
    asked.push(`${host}${pathname} ${new Headers(init?.headers).get('authorization') ?? 'no key'}`);
    if (host === 'eddy.test') return new Response('', { status: 404 });
    if (pathname.includes('acme')) return new Response('', { status: 404 });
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

const FROM_OWN = ['own.test/ms Bearer npm_S3cret', 'own.test/ms/-/ms-2.0.0.tgz Bearer npm_S3cret'];

it.each([
  ['the project’s', `${ROOT}/.npmrc`, undefined],
  ['the user’s', '/work/guest/home/.npmrc', undefined],
  ['the user’s, in the project', `${ROOT}/user.npmrc`, 'userconfig=./user.npmrc'],
  ['the user’s, in HOME', '/work/guest/home/user.npmrc', 'userconfig=~/user.npmrc'],
  ['the user’s, in $HOME', '/work/guest/home/user.npmrc', 'userconfig=${HOME}/user.npmrc'],
  ['the global one, in the project', `${ROOT}/global.npmrc`, 'globalconfig=./global.npmrc'],
  [
    'the global one, of the environment',
    `${ROOT}/global.npmrc`,
    'globalconfig=${PWD}/global.npmrc',
  ],
  ['none', undefined, undefined],
])(
  'COI: opening a project with a registry in .npmrc: %s',
  async (_name, npmrc, setting?: string) => {
    const pair = createMemoryFs();
    const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(pair.fsSync, {
      ownerEpoch: 'own-registry-install',
      initialRoots: ['/'],
    });
    setSyncMirror(authority, { async: pair.vfs });
    const write = (path: string, text: string) => {
      authority.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
      authority.writeFileSync(path, new TextEncoder().encode(text));
    };
    write(`${ROOT}/package.json`, manifest);
    if (npmrc) write(npmrc, NPMRC);
    if (setting) write(`${ROOT}/.npmrc`, `${setting}\n`);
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
      ...{ templateId: 'own', slug: 'own', fromScratch: true },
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
      resolverUrl: () => 'https://eddy.test/resolve',
      resolverBundleBaseUrl: () => undefined,
      resolverPin: () => undefined,
    });
    await state.activateAndEnsure(config);
    await state.quiesce();
    if (npmrc) expect(asked).toEqual(FROM_OWN);
    else expect(asked[0]).toBe('eddy.test/resolve no key');
    expect(authority.existsSync(`${ROOT}/node_modules/ms/package.json`)).toBe(true);
  },
);

it.each([
  ['.npmrc', `${ROOT}/.npmrc`],
  ['${HOME}', `${RIFTY_ACCOUNT.homedir}/user.npmrc`],
])('no-COI: toolchain.install of a project with a registry in %s', async (_name, npmrc) => {
  const { vfs, fsSync } = createMemoryFs();
  setSyncMirror(fsSync, { async: vfs });
  await vfs.mkdir(ROOT, { recursive: true });
  await vfs.writeFile(`${ROOT}/package.json`, manifest);
  await vfs.mkdir(RIFTY_ACCOUNT.homedir, { recursive: true });
  await vfs.writeFile(`${ROOT}/.npmrc`, 'userconfig=${HOME}/user.npmrc\n');
  await vfs.writeFile(npmrc, NPMRC);
  await installToolchainPackages({ cwd: ROOT, registryUrl }, new SyncMirrorVfs());
  expect(asked).toEqual(FROM_OWN);
});

it.each([
  ['the proxy names its own address of a tarball', ''],
  ['.npmrc names the proxy as the registry', 'registry=https://page.test/npm-registry/\n'],
])('no-COI: a proxy at a path of the page gets no key: %s', async (_name, line) => {
  vi.stubGlobal('location', new URL('https://page.test/assets/worker.js'));
  const { vfs, fsSync } = createMemoryFs();
  setSyncMirror(fsSync, { async: vfs });
  await vfs.mkdir(ROOT, { recursive: true });
  await vfs.writeFile(`${ROOT}/package.json`, manifest);
  await vfs.writeFile(`${ROOT}/.npmrc`, `${line}//page.test/:_authToken=npm_S3cret\n`);
  await installToolchainPackages({ cwd: ROOT, registryUrl: '/npm-registry' }, new SyncMirrorVfs());
  expect(asked).toEqual([
    'page.test/npm-registry/ms no key',
    'page.test/npm-registry/ms/-/ms-2.0.0.tgz no key',
  ]);
});

it.each([
  ['warn', 1],
  ['error', 0],
])(
  'no-COI: toolchain.install without an optional package whose key is not sent, at %s',
  async (level, times) => {
    const { vfs, fsSync } = createMemoryFs();
    setSyncMirror(fsSync, { async: vfs });
    await vfs.mkdir(ROOT, { recursive: true });
    const optionalDependencies = { '@acme/secret': '1.0.0' };
    await vfs.writeFile(
      `${ROOT}/package.json`,
      JSON.stringify({ ...JSON.parse(manifest), optionalDependencies }),
    );
    await vfs.writeFile(
      `${ROOT}/.npmrc`,
      `loglevel=${level}\n//registry.npmjs.org/:_authToken=npm_S3cret\n`,
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await installToolchainPackages({ cwd: ROOT, registryUrl }, new SyncMirrorVfs());
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines).toEqual(
        Array(times).fill(
          "npm warn optional @acme/secret is left out: Failed to fetch packument @acme/secret: 404: the key of npm's settings for https://registry.npmjs.org/ was not sent: the request goes through the registry proxy",
        ),
      );
    } finally {
      warn.mockRestore();
    }
    expect(asked.every((line) => line.endsWith(' no key'))).toBe(true);
    expect(await vfs.exists(`${ROOT}/node_modules/ms/package.json`)).toBe(true);
  },
);
