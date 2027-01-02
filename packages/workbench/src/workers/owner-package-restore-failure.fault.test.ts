/** ADR-0635: whatever keeps an open from restoring packages, the project opens and is not touched. */
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type InstallOptions, install } from '@riftydev/npm-client';
import { TARBALL_CACHE_ROOT } from '@riftydev/npm-client/installed';
import { Shell } from '@riftydev/shell';
import { type FsSync, MemoryVfs, type PersistFailureReport } from '@riftydev/vfs';
import {
  LinkResolvingFsSync,
  createMemoryFs,
  resetSyncMirror,
  setSyncMirror,
} from '@riftydev/vfs/internal';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  registryFixture,
  registryUrl,
} from '../../../../tests/integration/fixtures/registry/rollup-companions/fixture.mjs';
import { installStampPath, installStampSatisfied, stampTrusted } from '../glue/install-stamp.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { defineNodeCliProject, inspectProjectDefinition } from '../workbench/project-definition.ts';
import { packageRestoreFailure } from '../workbench/project-materialization.ts';
import type { OwnerProjectVfsFrame } from '../workbench/project-vfs-protocol.ts';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { createOwnerPackageState } from './owner-package-state.ts';
import { followingOwnerAuthority } from './owner-vfs-authority-view.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { vendoredRegistry } from './vendored-registry.test-fixture.ts';
import { currentWorkbenchPackageConfig } from './workbench-package-config.ts';
import { createWorkbenchProjectVfs } from './workbench-project-vfs.ts';

const ROOT = '/projects/saved';
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const encode = (text: string) => new TextEncoder().encode(text);
const manifest = (dependencies: Record<string, string>) =>
  `${JSON.stringify({ name: 'saved', version: '1.0.0', dependencies }, null, 2)}\n`;
const KLEUR = manifest({ kleur: '4.1.5' });
const SAVED = inspectProjectDefinition(
  defineNodeCliProject({
    id: 'saved',
    entryPath: '/src/main.js',
    files: { '/package.json': manifest({}), '/src/main.js': 'starter source\n' },
  }),
);
const savedBy = (version: string) =>
  readFileSync(
    new URL(
      `../../../../tests/e2e/fixtures/saved-by-0.12.0/vite-${version}/package-lock.json`,
      import.meta.url,
    ),
    'utf8',
  );

const rollup = registryFixture();
/** Real packages; of esbuild's native builds, which no lock may lack, what a lock needs. */
const companions = async (url: string): Promise<Response> => {
  const name = /^packument:\/*(@esbuild\/.+)$/.exec(decodeURIComponent(url))?.[1];
  if (name === undefined) return (await rollup).fetch(url.replace(/^packument:/, registryUrl));
  const version = '0.28.0';
  const dist = { tarball: `${registryUrl}/${name}.tgz`, integrity: 'sha512-AAAA' };
  const versions = { [version]: { name, version, os: ['none'], dist } };
  return Response.json({ name, 'dist-tags': { latest: version }, versions });
};

afterEach(resetSyncMirror);

/** Saved with kleur or fresh with ms. Real installer and packages. Faults at storage and network. */
async function savedProject(
  { runsScripts = false, defer = false, settleNested = false } = {},
  store?: FsSync,
) {
  const { authority, installStampClaims, appliedMutations } = createOwnerVfsAuthorityComposition(
    store ?? createMemoryFs().fsSync,
    {
      ownerEpoch: 'owner-package-restore-failure',
      initialRoots: ['/'],
    },
  );
  // As the owner runtime: packages see the store through its links.
  const links = new LinkResolvingFsSync(authority);
  setSyncMirror(links, { async: new SyncMirrorVfs() });
  const faults: {
    offline: boolean;
    flush: PersistFailureReport | undefined;
    fullAt: string;
  } = {
    offline: false,
    flush: undefined,
    fullAt: '',
  };
  const fullStorage = (): PersistFailureReport => ({
    failures: [
      {
        path: faults.fullAt,
        op: 'write',
        message: 'QuotaExceededError: no space',
      },
    ],
    total: 7,
  });
  const onPackagesRestored = vi.fn();
  const onInstallPending = vi.fn();
  const state = createOwnerPackageState({
    vfs: new SyncMirrorVfs(),
    fsSync: followingOwnerAuthority(authority, links),
    installStampClaims,
    // `fullAt`: the claim fits, then the new tree is written and this path does not.
    flush: async () => {
      if (store) return authority.flush();
      if (faults.flush) return faults.flush;
      if (faults.fullAt && authority.existsSync(`${ROOT}/node_modules/ms`)) return fullStorage();
      return { failures: [], total: 0 };
    },
    nodeWorkerRuntimeEnv: {},
    log: () => {},
    registry: vendoredRegistry(
      undefined,
      () => faults.offline,
      // Rollup comes; the wasm companion it needs here does not, and natives are not there.
      async (url) =>
        /rollup-|wasm-node/.test(url.replace('rollup-4.63.1.tgz', ''))
          ? new Response('', { status: url.includes('wasm-node') ? 503 : 404 })
          : companions(url),
    ),
    install: (options) => install(options as InstallOptions),
    onPackagesRestored,
    onInstallPending,
    resolverUrl: () => undefined,
    resolverBundleBaseUrl: () => undefined,
    resolverPin: () => undefined,
  });
  const write = (path: string, text: string) =>
    authority.writeFileSync(`${ROOT}${path}`, encode(text));
  // As the owner runtime does: the config comes from the disk, else from the definition.
  const open = () => state.activateAndEnsure(currentWorkbenchPackageConfig(SAVED, ROOT, links));
  const tree = () => {
    const files: Record<string, string> = {};
    const walk = (dir: string) => {
      for (const { name, isDirectory, isSymbolicLink } of authority.readdirSync(dir)) {
        const path = `${dir}/${name}`;
        if (path === installStampPath(ROOT)) continue;
        if (isDirectory) walk(path);
        else if (isSymbolicLink) files[path.slice(ROOT.length)] = authority.readlinkSync(path);
        else files[path.slice(ROOT.length)] = decode(authority.readFileBytesSync(path));
      }
    };
    walk(ROOT);
    return files;
  };
  const shell = new Shell({ cwd: ROOT });
  shell.registerCommand(
    'npm',
    state.createNpmCommand(
      async (_, line) => {
        await state.quiesce();
        const nested = new Shell({ cwd: ROOT });
        nested.registerCommand(
          'npm',
          state.createNpmCommand(
            async () => {
              throw new Error('nested install must use --ignore-scripts');
            },
            { shellOrigin: 'npm-script' },
          ),
        );
        const result = await nested.run(line);
        if (settleNested) await state.quiesce();
        return result.exitCode;
      },
      {
        shellOrigin: 'terminal',
        // With it an install writes npm's record of the tree.
        ...(runsScripts && {
          packageScripts: {
            run: () => Promise.reject(new Error('no package here has a script')),
            remove: async (path) => authority.rmSync(path, { recursive: true, force: true }),
            rename: async (from, to) => authority.renameSync(from, to),
            toGuestPath: (path) => path,
          },
        }),
      },
    ),
  );
  const claimsInstall = () => authority.existsSync(installStampPath(ROOT));
  authority.mkdirSync(`${ROOT}/src`, { recursive: true });
  write('/package.json', defer ? manifest({ ms: '2.0.0' }) : KLEUR);
  write('/src/main.js', 'user source\n');
  if (defer) {
    expect(
      await state.activateAndEnsure({
        ...currentWorkbenchPackageConfig(SAVED, ROOT, links),
        firstMaterialization: { kind: 'install' },
      }),
    ).toMatchObject({ kind: 'install' });
  } else {
    expect(await open()).toMatchObject({ outcome: 'installed' });
    await state.quiesce();
    expect(claimsInstall()).toBe(true);
  }
  return {
    authority,
    claims: installStampClaims,
    appliedMutations,
    links,
    claimsInstall,
    faults,
    onPackagesRestored,
    onInstallPending,
    open,
    shell,
    state,
    tree,
    write,
  };
}

type Saved = Awaited<ReturnType<typeof savedProject>>;

/** Owner's decision of 2027-01-02 (ADR-0635 Corrections): an open leaves a `node_modules` that stands as it
 * is, as on a machine; it installs where there is none. Each restore row runs both ways. */
const TREES = ['over the old tree', 'with no node_modules'] as const;
const bare = ({ authority, claims }: Saved) => {
  claims.remove(ROOT);
  authority.rmSync(`${ROOT}/node_modules`, { recursive: true, force: true });
};

const FAILURES: readonly {
  readonly name: string;
  readonly damage: (project: Saved) => void;
  readonly says: RegExp;
  readonly fix: (project: Saved) => void;
  /** The fix puts back the bytes the install record was made for: it vouches for the tree again. */
  readonly vouched?: true;
}[] = [
  ...['8.0.16', '7.3.6'].map((version) => ({
    name: `a lock 0.12.0 wrote for Vite ${version}`,
    damage: ({ write }: Saved) => {
      write('/package.json', manifest({ vite: version }));
      write('/package-lock.json', savedBy(version));
    },
    says: /npm-client\.lockfile\.earlier-rifty.* In the terminal: rm -f package-lock\.json && npm install \(/,
    fix: ({ authority, write }: Saved) => {
      authority.rmSync(`${ROOT}/package-lock.json`, { force: true });
      write('/package.json', KLEUR);
    },
  })),
  {
    name: 'a lock that is not JSON',
    damage: ({ write }) => write('/package-lock.json', '<<<<<<< HEAD\n'),
    says: /^package-lock\.json cannot be used and was left as it is: .*not valid JSON.*versions may change\)\.$/,
    fix: () => {},
  },
  {
    name: 'a manifest without packages that the installer refuses',
    vouched: true,
    damage: ({ write }) => write('/package.json', '{"private":true,"overrides":{"kleur":2}}\n'),
    says: /package-json\.overrides/,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
  {
    name: 'a lock of an unsupported version',
    damage: ({ write }) => write('/package-lock.json', '{"lockfileVersion":1}\n'),
    says: /npm-client\.lockfile\.v1\. .*If package-lock\.json is at fault: rm -f package-lock\.json && npm install \(/,
    fix: ({ authority }) => authority.rmSync(`${ROOT}/package-lock.json`, { force: true }),
  },
  {
    name: 'an unreachable registry',
    damage: ({ faults, write }) => {
      write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' }));
      faults.offline = true;
    },
    says: /^Failed to fetch packument ms: 503\. In the terminal: npm install, once that is fixed\./,
    fix: ({ faults }) => {
      faults.offline = false;
    },
  },
  {
    name: 'a range no version satisfies',
    vouched: true,
    damage: ({ write }) => write('/package.json', manifest({ kleur: '^99.0.0' })),
    says: /No matching version found for kleur@\^99\.0\.0/,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
  {
    name: 'a package.json that is not JSON',
    vouched: true,
    damage: ({ write }) => write('/package.json', '{ "name": '),
    says: /package\.json at \/package\.json is not valid JSON/,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
  {
    name: 'a package.json that is JSON but no manifest',
    vouched: true,
    damage: ({ write }) => write('/package.json', '[]\n'),
    says: /package\.json at \/package\.json must be an object/,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
  {
    name: 'a package.json with a range of the wrong type',
    vouched: true,
    damage: ({ write }) => write('/package.json', '{"name":"saved","dependencies":{"kleur":4}}\n'),
    says: /npm-client\.package-json\.dependencies/,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
  {
    name: 'a deleted package.json',
    vouched: true,
    damage: ({ authority }) => authority.rmSync(`${ROOT}/package.json`, { force: true }),
    says: /^package\.json is missing\./,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
];

it('reopening before the first run restores at open without notifying the closed session', async () => {
  const project = await savedProject({ defer: true });
  expect(await project.open()).toMatchObject({ outcome: 'installed' });
  expect(project.onInstallPending).not.toHaveBeenCalled();
  expect(project.onPackagesRestored).not.toHaveBeenCalled();
});

it('a project locked by npm 7 reopens, and its lock keeps version 2', async () => {
  const { open, shell, state, tree, write } = await savedProject();
  const lock = JSON.parse(tree()['/package-lock.json']!);
  const { version, resolved, integrity } = lock.packages['node_modules/kleur'];
  const old = {
    ...lock,
    lockfileVersion: 2,
    dependencies: { kleur: { version, resolved, integrity } },
  };
  write('/package-lock.json', `${JSON.stringify(old, null, 2)}\n`);
  const saved = tree();
  expect(await open()).toMatchObject({ outcome: 'existing' });
  await state.quiesce();
  expect(tree()).toEqual(saved);

  expect((await shell.run('npm install ms@2.0.0')).exitCode).toBe(0);
  await state.quiesce();
  const now = JSON.parse(tree()['/package-lock.json']!);
  expect([now.lockfileVersion, Object.keys(now.dependencies)]).toEqual([2, ['kleur', 'ms']]);
  expect(await open()).toMatchObject({ outcome: 'existing' });
});

const LOCK = `${ROOT}/package-lock.json`;
const MS = `${ROOT}/node_modules/ms/index.js`;

/** Refuse one real segment. Each retry must satisfy a new mount, including the lock. */
async function deferredReplica(settleNested = false) {
  const batches: string[][] = [];
  let fault: ((paths: string[]) => Promise<void>) | undefined;
  const directory = nativeReplica((step) => {
    if (step === 'segment.write') return fault?.(batches.at(-1)!);
  }, batches);
  const { fsSync, vfs: persisted } = await installOpfsFs(directory, { layout: 'replica' });
  onTestFinished(() => {
    fsSync.closeAll();
    vi.unstubAllGlobals();
  });
  const project = await savedProject({ defer: true, runsScripts: true, settleNested }, fsSync);
  const { shell, state, authority } = project;
  // Keep registry cache writes out of the refused segment.
  expect((await shell.run('npm --prefix /warmup install ms@2.0.0 kleur@4.1.5')).exitCode).toBe(0);
  await state.quiesce();
  expect((await fsSync.flush()).total).toBe(0);
  return {
    ...project,
    persisted,
    batches,
    directory,
    fsSync,
    refuse(path: string, wait?: Promise<void>, when: (paths: string[]) => boolean = () => true) {
      fault = async (paths) => {
        if (!paths.includes(path) || !when(paths)) return;
        fault = undefined;
        await wait;
        throw new DOMException('full', 'QuotaExceededError');
      };
    },
    async expectRefused(path: string) {
      await state.quiesce();
      const report = await fsSync.flush();
      expect(fault).toBeUndefined();
      expect(report.anyFailure?.((p) => p === path)).toBe(true);
      return report;
    },
    async reopen() {
      await state.quiesce();
      expect((await fsSync.flush()).total).toBe(0);
      expect(await project.open()).toMatchObject({ outcome: 'existing' });
      await state.quiesce();
      const lock = authority.readFileBytesSync(LOCK);
      const ms = authority.statSyncOrNull(MS);
      const bytes = ms && authority.readFileBytesSync(MS);
      fsSync.closeAll();
      const { fsSync: disk, vfs } = await installOpfsFs(directory, { layout: 'replica' });
      try {
        expect(await installStampSatisfied(vfs, ROOT, 'saved', 'coi')).not.toBeNull();
        expect(disk.readFileBytesSync(LOCK)).toEqual(lock);
        if (ms) {
          expect(disk.readFileBytesSync(MS)).toEqual(bytes);
          expect(disk.statSync(MS).mtime).toBe(ms.mtime);
        } else expect(disk.existsSync(`${ROOT}/node_modules/ms`)).toBe(false);
      } finally {
        disk.closeAll();
      }
    },
  };
}

it.each([false, true])(
  'mixed batch: the npm retry leaves a user manifest to its own save (explicit save: %s)',
  async (save) => {
    const project = await deferredReplica();
    const { authority, appliedMutations, state, shell, persisted, batches } = project;
    const path = `${ROOT}/package.json`;
    const original = await persisted.readFileText(path);
    const edit = JSON.stringify({ ...JSON.parse(original), description: 'user edit' });
    const release = authority.holdSaving();
    try {
      project.write('/package.json', edit);
      project.refuse(LOCK, undefined, (paths) => paths.includes(path));
      expect((await shell.run('npm install')).exitCode).toBe(0);
    } finally {
      release();
    }
    const refused = await project.expectRefused(LOCK);
    expect(refused.anyFailure?.((p) => p === path)).toBe(true);
    const start = batches.length;
    expect((await shell.run('npm install')).exitCode).toBe(0);
    await state.quiesce();
    expect(batches.slice(start).flat()).not.toContain(path);
    expect(decode(authority.readFileBytesSync(path))).toBe(edit);
    // Compaction can land the whole tree. Judge the report against the committed bytes.
    const report = await project.fsSync.flush();
    const saved = (await persisted.readFileText(path)) === edit;
    expect(report.anyFailure?.((p) => p === path)).toBe(!saved);
    expect(report.total).toBe(saved ? 0 : 1);
    const frames: OwnerProjectVfsFrame[] = [];
    const owner = createWorkbenchProjectVfs({
      projectRoot: ROOT,
      publicRoot: '/home/project',
      authority,
      appliedMutations,
      packageMutations: state.mutations,
      durability: 'durable',
      emit: (frame) => frames.push(frame),
      fatal: (error) => {
        throw error;
      },
    });
    const receipt = async (barrierId: string) => {
      await owner.handleFrame({
        type: 'rifty:owner-vfs-durability',
        barrierId,
        ownerEpoch: authority.ownerEpoch,
        treeRevision: authority.treeRevision,
      });
      return frames.at(-1);
    };
    try {
      owner.publishSnapshot();
      const after = await receipt('after-retry');
      expect(after).toMatchObject({ type: 'rifty:owner-vfs-durability-ack', ok: saved });
      if (!saved)
        expect(after).toMatchObject({
          error: { kind: 'persistence-failure', message: expect.stringContaining(path) },
        });
      if (save) {
        await owner.handleFrame({
          type: 'rifty:owner-vfs-commit',
          request: {
            kind: 'write',
            operationId: 'save',
            path,
            data: encode(edit),
            expectedVersion: authority.versionOf(path),
          },
        });
        expect(frames.at(-1)).toMatchObject({ type: 'rifty:owner-vfs-commit-ack', ok: true });
        const ack = await receipt('after-save');
        expect(ack).toMatchObject({ ok: true, receipt: { durability: 'durable' } });
      }
    } finally {
      await owner.close();
    }
    const installed = authority.readFileBytesSync(MS);
    const lock = authority.readFileBytesSync(LOCK);
    project.fsSync.closeAll();
    const { fsSync: disk, vfs } = await installOpfsFs(project.directory, { layout: 'replica' });
    try {
      const manifest = await vfs.readFileText(path);
      const stamp = await installStampSatisfied(vfs, ROOT, 'saved', 'coi');
      expect(manifest).toBe(saved || save ? edit : original);
      expect(disk.readFileBytesSync(MS)).toEqual(installed);
      expect(disk.readFileBytesSync(LOCK)).toEqual(lock);
      if (!save) expect(stamp !== null).toBe(saved);
    } finally {
      disk.closeAll();
    }
  },
);

it('a refusal before root scripts finish keeps the install pending', async () => {
  const project = await deferredReplica();
  project.write(
    '/package.json',
    JSON.stringify({ dependencies: { ms: '2.0.0' }, scripts: { postinstall: 'echo done' } }),
  );
  expect((await project.authority.flush())?.total).toBe(0);
  project.refuse(LOCK);
  const first = await project.shell.run('npm install');
  expect(first.exitCode, first.stderr + first.stdout).toBe(0);
  await project.expectRefused(LOCK);
  expect(project.onInstallPending).not.toHaveBeenCalled();
  expect((await project.shell.run('npm install')).exitCode).toBe(0);
  expect(project.onInstallPending.mock.calls).toEqual([[false]]);
  await project.reopen();
});

for (const when of ['before', 'after']) {
  it.each([LOCK, MS])(
    `a nested install's refused %s ${when} postinstall exits leaves Run pending until a healthy retry`,
    async (path) => {
      let release!: () => void;
      const holdSave = new Promise<void>((resolve) => {
        release = resolve;
      });
      if (when === 'before') release();
      const project = await deferredReplica(when === 'before');
      const { shell, claims, onInstallPending } = project;
      project.write(
        '/package.json',
        JSON.stringify({
          dependencies: { kleur: '4.1.5' },
          scripts: { postinstall: 'npm i --ignore-scripts ms@2.0.0' },
        }),
      );
      // Named npm saves the final manifest and lock after placing the files.
      project.refuse(
        path,
        holdSave,
        (paths) => project.authority.existsSync(MS) && (path === MS || !paths.includes(MS)),
      );
      try {
        const first = await shell.run('npm install');
        expect(first.exitCode, first.stderr + first.stdout).toBe(0);
        expect(onInstallPending.mock.calls).toEqual(when === 'before' ? [] : [[false]]);
      } finally {
        release();
      }
      await project.expectRefused(path);
      const pending = when === 'before' ? [] : [[false], [true]];
      expect(onInstallPending.mock.calls).toEqual(pending);
      expect(JSON.parse(decode(claims.read(ROOT)!))).toMatchObject({ durability: 'pending' });
      expect((await shell.run('npm install')).exitCode).toBe(0);
      await project.reopen();
      expect(onInstallPending.mock.calls).toEqual([...pending, [false]]);
    },
  );
}

async function interruptAtLock(project: Saved) {
  const lock = `${ROOT}/package-lock.json`;
  const original = project.authority.versionOf(lock);
  const cursor = project.appliedMutations.openCursor();
  const controller = new AbortController();
  const cancel = async () => {
    while (project.authority.versionOf(lock) === original) {
      await cursor.wait();
      for (const row of cursor.peek()) cursor.acknowledge(row.treeRevision);
    }
    controller.abort();
    cursor.close();
  };
  const [first] = await Promise.all([
    project.shell.run('npm install', { signal: controller.signal, awaitAbortSettlement: true }),
    cancel(),
  ]);
  return first;
}

it.each(['success', 'SIGINT', 'late refusal'])(
  'npm retry settles while a native write is held: %s',
  async (scenario) => {
    const late = scenario === 'late refusal';
    const path = `${ROOT}/${late ? 'package-lock.json' : 'src/main.js'}`;
    const batches: string[][] = [];
    let started!: () => void;
    let release!: () => void;
    const writing = new Promise<void>((resolve) => {
      started = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let armed = false;
    const directory = nativeReplica(async (step) => {
      if (!armed || step !== 'segment.write' || !batches.at(-1)?.includes(path)) return;
      armed = false;
      started();
      await held;
      if (late) throw new DOMException('full', 'QuotaExceededError');
    }, batches);
    const { fsSync } = await installOpfsFs(directory, { layout: 'replica' });
    try {
      const project = await savedProject({ defer: true, runsScripts: true }, fsSync);
      const { shell, state, faults, claims, authority, onInstallPending } = project;
      if (late) {
        expect((await shell.run('npm --prefix /warmup install ms@2.0.0')).exitCode).toBe(0);
        await state.quiesce();
        armed = true;
        expect((await interruptAtLock(project)).exitCode).toBe(130);
      } else {
        faults.offline = true;
        expect((await shell.run('npm install')).stderr).toContain('503');
        faults.offline = false;
        expect(authority.existsSync(`${ROOT}/package-lock.json`)).toBe(false);
        armed = true;
        project.write('/src/main.js', 'edit');
      }
      await state.quiesce();
      let reported = false;
      const saving = fsSync.flush().then((report) => {
        reported = true;
        return report;
      });
      await writing;
      const outcome = await (scenario === 'SIGINT'
        ? interruptAtLock(project)
        : shell.run('npm install'));
      // Exit precedes even the storage watchdog's report.
      expect(reported).toBe(false);
      expect(outcome.exitCode).toBe(scenario === 'SIGINT' ? 130 : 0);
      release();
      await state.quiesce();
      if (late) {
        expect((await saving).total).toBeGreaterThan(0);
        expect(stampTrusted(JSON.parse(decode(claims.read(ROOT)!)), 'coi')).toBe(false);
        expect(onInstallPending.mock.calls.at(-1)).toEqual([true]);
        expect((await shell.run('npm install')).exitCode).toBe(0);
        await state.quiesce();
        expect(await project.open()).toMatchObject({ outcome: 'existing' });
      } else {
        expect((await saving).total).toBe(0);
      }
    } finally {
      release();
      fsSync.closeAll();
      vi.unstubAllGlobals();
    }
  },
);

it.each(['install', 'nested uninstall'])(
  'a refused replica batch during %s recovers on the next healthy install and survives a disk reopen',
  async (operation) => {
    const removed = operation === 'nested uninstall';
    const project = await deferredReplica();
    const { shell, authority, claims, onInstallPending } = project;
    if (removed)
      project.write(
        '/package.json',
        JSON.stringify({
          dependencies: { ms: '2.0.0' },
          scripts: { postinstall: 'npm uninstall --ignore-scripts ms' },
        }),
      );
    const path = removed ? `${ROOT}/node_modules/ms` : MS;
    project.refuse(path, undefined, () => !removed || !authority.existsSync(MS));
    expect((await shell.run('npm install')).exitCode).toBe(0);
    await project.expectRefused(path);
    expect(stampTrusted(JSON.parse(decode(claims.read(ROOT)!)), 'coi')).toBe(false);
    expect(onInstallPending.mock.calls.at(-1)?.[0] ?? true).toBe(true);
    const untouched = () =>
      [MS, LOCK].map((p) => [authority.versionOf(p), authority.statSyncOrNull(p)?.mtime]);
    const before = untouched();
    expect((await shell.run('npm install')).exitCode).toBe(0);
    await project.reopen();
    if (!removed) expect(untouched()).toEqual(before);
    expect(authority.existsSync(MS)).toBe(!removed);
    expect(onInstallPending.mock.calls.at(-1)).toEqual([false]);
  },
);

it('a later manual storage refusal cannot rearm a completed first install', async () => {
  const project = await deferredReplica();
  project.write(
    '/package.json',
    JSON.stringify({
      dependencies: { ms: '2.0.0' },
      scripts: { postinstall: 'echo done' },
    }),
  );
  expect((await project.shell.run('npm install')).exitCode).toBe(0);
  await project.state.quiesce();
  const added = `${ROOT}/node_modules/kleur/index.js`;
  project.refuse(added);
  expect((await project.shell.run('npm install kleur@4.1.5')).exitCode).toBe(0);
  await project.expectRefused(added);
  expect(JSON.parse(decode(project.claims.read(ROOT)!))).toMatchObject({ durability: 'pending' });
  expect(project.onInstallPending.mock.calls).toEqual([[false]]);
});

it.each([
  'npm install kleur@4.1.5',
  'npm install --force=kleur@4.1.5',
  'npm uninstall ms',
  'npm uninstall --ignore-scripts ms',
])('%s leaves the whole-project install pending', async (line) => {
  const project = await savedProject({ defer: true, runsScripts: true });
  expect((await project.shell.run(line)).exitCode).toBe(0);
  await project.state.quiesce();
  expect(project.onInstallPending).not.toHaveBeenCalled();
  expect((await project.shell.run('npm i')).exitCode).toBe(0);
  await project.state.quiesce();
  expect(project.onInstallPending.mock.calls).toEqual([[false]]);
});

it.each(['npm i --ignore-scripts', 'npm install'])(
  '%s honors script settings for a whole-project install',
  async (line) => {
    const project = await savedProject({ defer: true, runsScripts: true });
    project.write(
      '/package.json',
      JSON.stringify({ dependencies: { ms: '2.0.0' }, scripts: { postinstall: 'false' } }),
    );
    if (line === 'npm install') project.write('/.npmrc', 'ignore-scripts=true\n');
    expect((await project.shell.run(line)).exitCode).toBe(0);
    await project.state.quiesce();
    expect(project.onInstallPending.mock.calls).toEqual([[false]]);
  },
);

it.each(['--legacy-peer-deps true', '--force true', '--ignore-scripts=false'])(
  'npm install %s keeps Run pending when the root hook fails, then ci can skip scripts',
  async (flags) => {
    const project = await savedProject({ defer: true, runsScripts: true });
    project.write(
      '/package.json',
      JSON.stringify({
        dependencies: { ms: '2.0.0' },
        scripts: { postinstall: 'false' },
      }),
    );
    const first = await project.shell.run(`npm install ${flags}`);
    expect(first.exitCode, first.stderr).toBe(1);
    expect(first.stdout).toContain('postinstall');
    await project.state.quiesce();
    expect(project.onInstallPending).not.toHaveBeenCalled();
    expect((await project.shell.run('npm ci --ignore-scripts')).exitCode).toBe(0);
    await project.state.quiesce();
    expect(project.onInstallPending.mock.calls).toEqual([[false]]);
  },
);

it('a relayed tree operation does not finish the guest npm lifecycle', async () => {
  const project = await savedProject({ defer: true });
  const shell = new Shell({ cwd: ROOT });
  shell.registerCommand(
    'npm',
    project.state.createNpmCommand(
      async () => {
        throw new Error('scripts belong to the guest');
      },
      { relayed: true },
    ),
  );
  expect((await shell.run('npm install')).exitCode).toBe(0);
  await project.state.quiesce();
  expect(project.onInstallPending).not.toHaveBeenCalled();
  expect((await project.shell.run('npm ci')).exitCode).toBe(0);
  await project.state.quiesce();
  expect(project.onInstallPending.mock.calls).toEqual([[false]]);
});

it.each([false, true])(
  'interrupt after generating a lock that did not persist repairs it at the first retry (prior failed hook: %s)',
  async (failedHook) => {
    const project = await deferredReplica();
    if (failedHook) {
      project.write(
        '/package.json',
        JSON.stringify({ dependencies: { ms: '2.0.0' }, scripts: { postinstall: 'false' } }),
      );
      expect((await project.shell.run('npm install')).exitCode).toBe(1);
      await project.state.quiesce();
      project.write('/package.json', manifest({ ms: '2.0.0', kleur: '4.1.5' }));
    }
    expect((await project.authority.flush())?.total).toBe(0);
    project.refuse(LOCK);
    expect((await interruptAtLock(project)).exitCode).toBe(130);
    await project.expectRefused(LOCK);
    const version = project.authority.versionOf(LOCK);
    expect(version).toBeTruthy();
    expect((await project.shell.run('npm install')).exitCode).toBe(0);
    await project.reopen();
    expect(project.authority.versionOf(LOCK)).toBe(version);
  },
);

it.each([false, true])(
  'a refused package write leaves a healthy lock untouched (prior lock refusal: %s)',
  async (prior) => {
    const project = await deferredReplica();
    project.write(
      '/package.json',
      JSON.stringify({ dependencies: { ms: '2.0.0' }, scripts: { postinstall: 'false' } }),
    );
    expect((await project.authority.flush())?.total).toBe(0);
    if (prior) {
      project.refuse(LOCK);
      expect((await project.shell.run('npm install')).exitCode).toBe(1);
      await project.expectRefused(LOCK);
    }
    expect((await project.shell.run('npm install')).exitCode).toBe(1);
    await project.state.quiesce();
    const version = project.authority.versionOf(LOCK);
    expect(version).toBeTruthy();
    project.authority.rmSync(`${ROOT}/node_modules/ms`, { recursive: true });
    expect((await project.authority.flush())?.total).toBe(0);
    project.refuse(MS);
    expect((await project.shell.run('npm install --ignore-scripts')).exitCode).toBe(0);
    const report = await project.expectRefused(MS);
    expect(report.anyFailure?.((p) => p === LOCK)).toBe(false);
    expect((await project.shell.run('npm install --ignore-scripts')).exitCode).toBe(0);
    await project.reopen();
    expect(project.authority.versionOf(LOCK)).toBe(version);
  },
);

it('a held lock refusal and a second refusal leave Run pending until the first healthy retry', async () => {
  const project = await deferredReplica();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  project.refuse(LOCK, held);
  try {
    expect((await project.shell.run('npm install')).exitCode).toBe(0);
    expect(project.onInstallPending.mock.calls).toEqual([[false]]);
  } finally {
    release();
  }
  await project.expectRefused(LOCK);
  const refused = project.authority.versionOf(LOCK);
  expect(refused).toBeTruthy();
  expect(JSON.parse(decode(project.claims.read(ROOT)!))).toMatchObject({ durability: 'pending' });
  project.refuse(LOCK);
  expect((await project.shell.run('npm install')).exitCode).toBe(0);
  await project.expectRefused(LOCK);
  expect(project.onInstallPending.mock.calls.at(-1)).toEqual([true]);
  expect((await project.shell.run('npm install')).exitCode).toBe(0);
  await project.reopen();
  expect(project.authority.versionOf(LOCK)).toBe(refused);
  expect(project.onInstallPending.mock.calls).toEqual([[false], [true], [false], [true], [false]]);
  expect(project.onPackagesRestored).not.toHaveBeenCalled();
});

describe('a saved project whose packages cannot be restored', () => {
  it.each(FAILURES)(
    '$name, over the old tree: opens untouched, says nothing, and npm install repairs it',
    async (row) => {
      const project = await savedProject();
      row.damage(project);
      project.write('/node_modules/kleur/stale.js', 'of the old tree\n');
      const before = project.tree();
      const record = project.claims.read(ROOT);

      const acquired = await project.open();
      await project.state.quiesce();

      expect(packageRestoreFailure(acquired)).toBeUndefined();
      expect(project.tree()).toEqual(before);
      expect(project.claims.read(ROOT)).toEqual(record);
      expect(project.onPackagesRestored).not.toHaveBeenCalled();

      row.fix(project);
      expect((await project.shell.run('npm install')).exitCode).toBe(0);
      await project.state.quiesce();

      const repaired = project.tree();
      expect(repaired['/src/main.js']).toBe('user source\n');
      expect(repaired['/node_modules/kleur/package.json']).toBeDefined();
      // The open left the record as it was: this install goes by it (`keptTree`). Where it vouches
      // for the tree the unchanged package stays, as npm 11.21.3 does. Not npm's where it does not:
      // the package is put anew and the file goes; npm keeps it in every row
      // (`backlog/npm-client/hand-patch-without-trusted-record`; a typed install over such a tree: a later step).
      expect(repaired['/node_modules/kleur/stale.js']).toBe(
        row.vouched ? 'of the old tree\n' : undefined,
      );
      expect(project.claimsInstall()).toBe(true);
      expect(project.onPackagesRestored).not.toHaveBeenCalled();
      expect(packageRestoreFailure(await project.open())).toBeUndefined();
    },
  );

  it.each(FAILURES)(
    '$name, with no node_modules: opens untouched, unclaimed, and npm install repairs it',
    async (row) => {
      const project = await savedProject();
      bare(project);
      row.damage(project);
      const before = project.tree();

      const acquired = await project.open();
      await project.state.quiesce();

      expect(packageRestoreFailure(acquired)).toMatch(row.says);
      expect(packageRestoreFailure(acquired)).not.toContain(ROOT);
      expect(project.tree()).toEqual(before);
      expect(project.claimsInstall()).toBe(false);
      expect(project.onPackagesRestored).not.toHaveBeenCalled();

      row.fix(project);
      expect((await project.shell.run('npm install')).exitCode).toBe(0);
      await project.state.quiesce();

      const repaired = project.tree();
      expect(repaired['/src/main.js']).toBe('user source\n');
      expect(repaired['/node_modules/kleur/package.json']).toBeDefined();
      expect(repaired['/node_modules/kleur/stale.js']).toBeUndefined();
      expect(project.claimsInstall()).toBe(true);
      expect(project.onPackagesRestored).toHaveBeenCalledTimes(1);
      expect(packageRestoreFailure(await project.open())).toBeUndefined();
    },
  );

  it.each(['an open with no node_modules', 'npm install'])(
    'every dependency removed, %s: an empty tree and lock, though the old lock holds a bin',
    async (surface) => {
      const project = await savedProject();
      const lock = JSON.parse(project.tree()['/package-lock.json']!);
      lock.packages['node_modules/kleur'].bin = { kleur: 'index.js' };
      project.write('/package-lock.json', JSON.stringify(lock));
      project.write('/package.json', '{"private":true}\n');

      if (surface === 'npm install')
        expect((await project.shell.run('npm install')).exitCode).toBe(0);
      else {
        bare(project);
        expect(await project.open()).toMatchObject({ outcome: 'installed', packages: [] });
      }
      await project.state.quiesce();

      expect(project.tree()['/node_modules/kleur/package.json']).toBeUndefined();
      expect(JSON.parse(project.tree()['/package-lock.json']!).packages).toEqual({});
      expect(project.claimsInstall()).toBe(true);
    },
  );

  it('every dependency removed, an open over the old tree: it and the lock stay', async () => {
    const project = await savedProject();
    project.write('/package.json', '{"private":true}\n');
    const before = project.tree();

    expect(await project.open()).toMatchObject({ outcome: 'existing' });
    await project.state.quiesce();
    expect(project.tree()).toEqual(before);
  });

  it.each(TREES)('an open, %s, does not rewrite a manifest only npm accepts', async (tree) => {
    const project = await savedProject();
    if (tree === 'with no node_modules') bare(project);
    // `""` is npm's "any version"; the session config takes only explicit ranges.
    const anyVersion = '\uFEFF{"name":"saved","dependencies":{"kleur":""}}\n';
    project.write('/package.json', anyVersion);

    expect(await project.open()).toMatchObject({
      outcome: tree === 'with no node_modules' ? 'installed' : 'existing',
    });

    expect(project.authority.readFileBytesSync(`${ROOT}/package.json`)).toEqual(encode(anyVersion));
    await project.state.quiesce();
    expect(await project.open()).toMatchObject({ outcome: 'existing' });
  });

  it('with no node_modules, a later open restores the packages once the cause is gone, and has nobody to notify', async () => {
    const project = await savedProject();
    bare(project);
    project.write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' }));
    project.faults.offline = true;
    expect(packageRestoreFailure(await project.open())).toBeDefined();
    project.faults.offline = false;

    expect(await project.open()).toMatchObject({ outcome: 'installed' });

    expect(project.claimsInstall()).toBe(true);
    // The session it would tell is closed: telling it failed the install (ClosedHandleError).
    expect(project.onPackagesRestored).not.toHaveBeenCalled();
  });

  it('npm install without a package.json restores nothing and does not clear the notice', async () => {
    const project = await savedProject();
    project.authority.rmSync(`${ROOT}/package.json`, { force: true });
    bare(project); // over a tree that stands the open gives no notice
    expect(packageRestoreFailure(await project.open())).toBeDefined();

    expect((await project.shell.run('npm install')).stdout).toContain('no dependencies to install');

    expect(project.claimsInstall()).toBe(false);
    expect(project.onPackagesRestored).not.toHaveBeenCalled();
  });

  it('a failed npm install in the terminal keeps the old tree too', async () => {
    const project = await savedProject();
    const wanted = manifest({ kleur: '4.1.5', ms: '2.0.0' });
    project.write('/package.json', wanted);
    project.faults.offline = true;
    await project.open();
    const before = project.tree();

    expect((await project.shell.run('npm install')).exitCode).not.toBe(0);
    await project.state.quiesce();

    expect(project.tree()).toEqual(before);
    expect(project.claimsInstall()).toBe(false);
    expect(project.onPackagesRestored).not.toHaveBeenCalled();
  });

  it.each(['npm install', 'npm install ms', 'npm install -D ms', 'npm uninstall vite', 'npm ci'])(
    '%s over a lock 0.12.0 wrote: says what to do and changes no file',
    async (command) => {
      const project = await savedProject();
      project.write('/package.json', manifest({ vite: '7.3.6' }));
      project.write('/package-lock.json', savedBy('7.3.6'));
      const before = project.tree();

      const { exitCode, stderr } = await project.shell.run(command);
      await project.state.quiesce();

      expect(exitCode).toBe(1);
      expect(stderr).toMatch(/earlier-rifty.*package-lock\.json.*: delete it and run npm install/);
      expect(project.tree()).toEqual(before);
    },
  );

  it('a node_modules with nothing but the install record of an install that failed is empty: the open installs', async () => {
    const project = await savedProject();
    const record = JSON.parse(decode(project.claims.read(ROOT)!));
    bare(project);
    project.authority.mkdirSync(`${ROOT}/node_modules`, {});
    const pending = { ...record, durability: 'pending', epoch: 'failed' };
    project.claims.write(ROOT, encode(JSON.stringify(pending)), { mkdirTree: false });

    expect(await project.open()).toMatchObject({ outcome: 'installed' });
    expect(project.tree()).toHaveProperty(['/node_modules/kleur/index.js']);
  });

  it('an install record that holds, npm’s record of the tree not JSON: the open says nothing', async () => {
    const project = await savedProject();
    project.write('/node_modules/.package-lock.json', 'damaged');
    const before = project.tree();

    expect(packageRestoreFailure(await project.open())).toBeUndefined();
    expect(project.tree()).toEqual(before);
  });

  it.each(['a file', 'a link to nowhere', 'a link to an empty directory'])(
    '%s in place of node_modules is the user’s: the open leaves it',
    async (what) => {
      const project = await savedProject();
      bare(project);
      if (what === 'a file') project.write('/node_modules', 'mine\n');
      else project.authority.symlinkSync('target', `${ROOT}/node_modules`);
      if (what.endsWith('directory')) project.authority.mkdirSync(`${ROOT}/target`, {});
      const before = project.tree();

      const opened = await project.open();
      expect(packageRestoreFailure(opened)).toBeUndefined();
      expect(opened).toMatchObject({ outcome: 'existing' });
      expect(project.tree()).toEqual(before);
    },
  );

  // Storage faults meet an install; an open makes one only where there is no tree.
  it('storage that cannot take the claim, over the old tree: the open installs nothing and says nothing', async () => {
    const project = await savedProject();
    project.write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' }));
    project.faults.flush = {
      failures: [
        { path: installStampPath(ROOT), op: 'write', message: 'QuotaExceededError: no space' },
      ],
      total: 1,
    };
    const before = project.tree();

    expect(packageRestoreFailure(await project.open())).toBeUndefined();
    expect(project.tree()).toEqual(before);
    expect(project.onPackagesRestored).not.toHaveBeenCalled();
  });

  it.each([
    'takes the new tree but not its lock',
    'takes the new tree but not the record of it',
    'takes the claim but not the new tree',
  ])(
    'storage that %s, over the old tree: the open installs nothing and says nothing',
    async (what) => {
      const project = await savedProject();
      project.write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' }));
      project.faults.fullAt = what.includes('lock')
        ? `${ROOT}/package-lock.json`
        : what.includes('record')
          ? installStampPath(ROOT)
          : `${ROOT}/node_modules/ms/index.js`;
      const [before, record] = [project.tree(), project.claims.read(ROOT)];

      expect(packageRestoreFailure(await project.open())).toBeUndefined();
      await project.state.quiesce();
      expect(project.tree()).toEqual(before);
      expect(project.claims.read(ROOT)).toEqual(record);
      expect(project.onPackagesRestored).not.toHaveBeenCalled();
    },
  );

  it('storage that takes the new tree but not its lock, with no node_modules: says so, and npm install writes the lock again', async () => {
    const project = await savedProject();
    bare(project);
    const lock = `${ROOT}/package-lock.json`;
    project.write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' }));
    project.faults.fullAt = lock;

    expect(packageRestoreFailure(await project.open())).toMatch(
      /^Packages were not saved: .*package-lock\.json: QuotaExceededError/,
    );

    // The session holds the right lock already; only writing it again takes it to the disk.
    project.faults.fullAt = '';
    const writes = vi.spyOn(project.authority, 'writeFileSync');
    expect((await project.shell.run('npm install')).exitCode).toBe(0);
    await project.state.quiesce();
    expect(writes.mock.calls.map(([path]) => path)).toContain(lock);
    expect(project.onPackagesRestored).toHaveBeenCalledTimes(1);
  });

  it('storage that takes the new tree but not the record of it, with no node_modules: the notice names the cause', async () => {
    const project = await savedProject();
    bare(project);
    project.write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' }));
    project.faults.fullAt = installStampPath(ROOT);

    expect(packageRestoreFailure(await project.open())).toMatch(
      /^Packages were not saved: the install stamp failed to persist .*QuotaExceededError/,
    );
  });

  it('storage that takes the claim but not the new tree, with no node_modules: opens, says so until an install is kept', async () => {
    const project = await savedProject();
    bare(project);
    const wanted = manifest({ kleur: '4.1.5', ms: '2.0.0' });
    project.write('/package.json', wanted);
    project.faults.fullAt = `${ROOT}/node_modules/ms/index.js`;

    const failure = packageRestoreFailure(await project.open());

    expect(failure).toMatch(
      /^Packages were not saved: .*QuotaExceededError.*\. In the terminal: npm install, once that is fixed\.$/,
    );
    expect(failure).not.toContain(ROOT);
    expect(
      JSON.parse(decode(project.authority.readFileBytesSync(installStampPath(ROOT)))),
    ).toMatchObject({ durability: 'pending' });
    expect(project.tree()['/package.json']).toBe(wanted);
    expect(project.tree()['/src/main.js']).toBe('user source\n');

    // As npm's, the command exits before storage has kept the tree; the notice waits for storage.
    expect((await project.shell.run('npm install')).exitCode).toBe(0);
    await project.state.quiesce();
    expect(project.onPackagesRestored).not.toHaveBeenCalled();

    project.faults.fullAt = '';
    expect((await project.shell.run('npm install')).exitCode).toBe(0);
    await project.state.quiesce();
    expect(project.onPackagesRestored).toHaveBeenCalledTimes(1);
    expect(project.claimsInstall()).toBe(true);
    expect(await project.open()).toMatchObject({ outcome: 'existing' });
  });
});

/** Everything of the user's outside node_modules: kind, bytes, mode; of a link, also what it names. */
function userFiles({ authority, links }: Saved): Record<string, string> {
  const entries: Record<string, string> = {};
  // Not decoded: a lost BOM must show.
  const bytesOf = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
  const walk = (dir: string) => {
    for (const { name } of authority.readdirSync(dir)) {
      const path = `${dir}/${name}`;
      if (path === `${ROOT}/node_modules`) continue;
      const stat = authority.lstatSync(path);
      const content = stat.isSymbolicLink
        ? `-> ${authority.readlinkSync(path)} ${links.existsSync(path) ? bytesOf(links.readFileBytesSync(path)) : 'nothing'}`
        : stat.isFile
          ? bytesOf(authority.readFileBytesSync(path))
          : 'directory';
      entries[path.slice(ROOT.length)] = `${stat.mode?.toString(8)} ${content}`;
      if (stat.isDirectory) walk(path);
    }
  };
  walk(ROOT);
  return entries;
}

type Damage = (project: Saved) => void;
const link =
  (path: string, target: string): Damage =>
  ({ authority }) => {
    authority.rmSync(`${ROOT}${path}`, { force: true });
    authority.symlinkSync(target, `${ROOT}${path}`);
  };
const MANIFESTS: Record<string, Damage> = {
  saved: () => {},
  changed: ({ write }) => write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' })),
  'without packages': ({ write }) => write('/package.json', '{"private":true}\n'),
  'whose companion cannot be downloaded': ({ write }) =>
    write('/package.json', '{"optionalDependencies":{"rollup":"4.63.1"}}\n'),
  missing: ({ authority }) => authority.rmSync(`${ROOT}/package.json`, { force: true }),
  'of no bytes': ({ write }) => write('/package.json', ''),
  broken: ({ write }) => write('/package.json', '{ "name": '),
  'a link': (project) => {
    project.write('/src/manifest.json', manifest({ ms: '2.0.0' }));
    link('/package.json', 'src/manifest.json')(project);
  },
  'a link to package-lock.json': link('/package.json', 'package-lock.json'),
  'a link into node_modules': (project) => {
    project.write('/node_modules/data.json', manifest({ ms: '2.0.0' }));
    link('/package.json', 'node_modules/data.json')(project);
  },
};
const LOCKS: Record<string, Damage> = {
  saved: () => {},
  missing: ({ authority }) => authority.rmSync(`${ROOT}/package-lock.json`, { force: true }),
  broken: ({ write }) => write('/package-lock.json', '<<<<<<< HEAD\n'),
  'of 0.12.0': ({ write }) => write('/package-lock.json', savedBy('7.3.6')),
  'a link to the saved lock': (project) => {
    const { authority, write } = project;
    write('/src/lock.json', decode(authority.readFileBytesSync(`${ROOT}/package-lock.json`)));
    link('/package-lock.json', 'src/lock.json')(project);
  },
  'a link to a file of the user': (project) => {
    project.write('/src/data.json', '{"some":"user data"}\n');
    link('/package-lock.json', 'src/data.json')(project);
  },
  'a link to package.json': link('/package-lock.json', 'package.json'),
  'a link to nothing': link('/package-lock.json', 'src/none.json'),
  'a link into node_modules': (project) => {
    const { authority, write } = project;
    write(
      '/node_modules/lock.json',
      decode(authority.readFileBytesSync(`${ROOT}/package-lock.json`)),
    );
    link('/package-lock.json', 'node_modules/lock.json')(project);
  },
};
const CONDITIONS: Record<string, Damage> = {
  'all reachable': () => {},
  offline: ({ faults }) => {
    faults.offline = true;
  },
  'no space for the tree': ({ faults }) => {
    faults.fullAt = `${ROOT}/node_modules/ms/index.js`;
  },
};
const unreadable = ['missing', 'of no bytes', 'broken'];

describe('an open writes no file of the user', () => {
  const INTO_TREE = 'a link into node_modules';
  it.each(
    TREES.flatMap((tree) =>
      Object.keys(MANIFESTS).flatMap((wanted) =>
        Object.keys(LOCKS).flatMap((lock) =>
          // With no node_modules there is none to link into.
          tree !== 'over the old tree' && (wanted === INTO_TREE || lock === INTO_TREE)
            ? []
            : Object.keys(CONDITIONS).map((condition) => ({ tree, wanted, lock, condition })),
        ),
      ),
    ),
  )(
    '$tree, manifest $wanted, lock $lock, $condition',
    async ({ tree, wanted, lock, condition }) => {
      const project = await savedProject();
      const { authority, write } = project;
      write(
        '/package-lock.json',
        `${decode(authority.readFileBytesSync(`${ROOT}/package-lock.json`))}\n`,
      );
      authority.chmodSync(`${ROOT}/package-lock.json`, 0o600);
      authority.chmodSync(`${ROOT}/src/main.js`, 0o755);
      if (tree !== 'over the old tree') bare(project);
      LOCKS[lock]!(project);
      MANIFESTS[wanted]!(project);
      CONDITIONS[condition]!(project);
      const before = userFiles(project);
      const oldTree = authority.existsSync(`${ROOT}/node_modules/kleur/package.json`);
      const [treeBefore, record] = [project.tree(), project.claims.read(ROOT)];

      const failure = packageRestoreFailure(await project.open());
      await project.state.quiesce();

      const after = userFiles(project);
      if (tree === 'over the old tree') {
        expect(failure).toBeUndefined();
        expect(after).toEqual(before);
        expect(project.tree()).toEqual(treeBefore);
        expect(project.claims.read(ROOT)).toEqual(record);
        return;
      }
      if (lock.startsWith('a link') || wanted.startsWith('a link')) {
        expect(failure).toMatch(/is a symbolic link; an open installs nothing then/);
        expect(after).toEqual(before);
        expect(authority.existsSync(`${ROOT}/node_modules/kleur/package.json`)).toBe(oldTree);
        expect(project.claimsInstall()).toBe(false);
        return;
      }
      const installed = failure === undefined || failure.startsWith('Packages were not saved');
      if (installed) {
        // The one exception: a completed install writes its lock, as npm install does.
        const { '/package-lock.json': written, ...others } = after;
        const { '/package-lock.json': _, ...othersBefore } = before;
        expect(others).toEqual(othersBefore);
        expect(JSON.parse(written!.slice(written!.indexOf(' ')))).toMatchObject({
          lockfileVersion: 3,
        });
      } else {
        expect(after).toEqual(before);
      }
      if (!installed) {
        expect(authority.existsSync(`${ROOT}/node_modules/kleur/package.json`)).toBe(oldTree);
        expect(project.claimsInstall()).toBe(false);
      }
      if (unreadable.includes(wanted)) expect(failure).toMatch(/^package\.json|not valid JSON/);
      // Offline the optional rollup itself is skipped, as npm does.
      if (wanted.startsWith('whose companion') && condition !== 'offline')
        expect(failure).toBeDefined();
      if (wanted.startsWith('whose companion') && lock === 'missing' && condition !== 'offline')
        expect(failure).toMatch(/wasm-node@4\.63\.1.*could not be downloaded/);
      if (wanted === 'without packages' && lock === 'saved') {
        expect(failure).toBeUndefined();
        expect(authority.existsSync(`${ROOT}/node_modules/kleur`)).toBe(false);
      }
    },
  );

  it('a linked package.json or package-lock.json whose install is on record: healthy, nothing written', async () => {
    const project = await savedProject();
    const { authority, write } = project;
    for (const name of ['package.json', 'package-lock.json']) {
      write(`/src/${name}`, decode(authority.readFileBytesSync(`${ROOT}/${name}`)));
      link(`/${name}`, `src/${name}`)(project);
    }
    const before = userFiles(project);

    expect(await project.open()).toMatchObject({ outcome: 'existing' });
    expect(userFiles(project)).toEqual(before);
  });

  it('a linked package-lock.json: the npm install the notice names installs through it, as npm does', async () => {
    const project = await savedProject();
    const { authority, write } = project;
    write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' }));
    write(
      '/node_modules/lock.json',
      decode(authority.readFileBytesSync(`${ROOT}/package-lock.json`)),
    );
    link('/package-lock.json', 'node_modules/lock.json')(project);

    expect(packageRestoreFailure(await project.open())).toBeUndefined();
    expect((await project.shell.run('npm install')).exitCode).toBe(0);
    await project.state.quiesce();
    expect(decode(authority.readFileBytesSync(`${ROOT}/node_modules/lock.json`))).toContain(
      '"node_modules/ms"',
    );
    expect(project.onPackagesRestored).not.toHaveBeenCalled();
  });

  it('an install record of another project at this root', async () => {
    const project = await savedProject();
    const { claims, write, faults } = project;
    const record = JSON.parse(decode(claims.read(ROOT)!));
    claims.write(ROOT, encode(JSON.stringify({ ...record, slug: 'another' })), {
      mkdirTree: false,
    });
    write('/package.json', `\uFEFF${manifest({ ms: '2.0.0' })}`);
    faults.offline = true;
    const before = userFiles(project);

    expect(packageRestoreFailure(await project.open())).toBeUndefined();
    expect(userFiles(project)).toEqual(before);
  });

  // npm 11.21.3, 2026-12-24: over a changed package.json dot entries stay, a file no package owns goes.
  const OWN = ['.keep', '.cache/tool/state', '.prisma/client/index.js'];
  const MODULES = '/node_modules';
  const withOwnEntries = async () => {
    const project = await savedProject();
    for (const name of [...OWN, '.bin/gone', 'mine.txt', 'kleur/mine.txt', 'kleur/index.js']) {
      project.authority.mkdirSync(dirname(`${ROOT}${MODULES}/${name}`), { recursive: true });
      project.write(`${MODULES}/${name}`, 'mine');
    }
    return project;
  };
  const mine = (project: Saved) =>
    Object.entries(project.tree())
      .filter(([, text]) => text === 'mine')
      .map(([path]) => path.slice(MODULES.length + 1))
      .sort();

  it('an open over the packages of a changed package.json leaves every entry where it is', async () => {
    const project = await withOwnEntries();
    project.write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' }));
    const before = mine(project);
    expect(await project.open()).toMatchObject({ outcome: 'existing' });
    await project.state.quiesce();
    expect(mine(project)).toEqual(before);
    expect(project.claimsInstall()).toBe(true);
  });

  it.each([
    ['npm install', manifest({ kleur: '4.1.5', ms: '2.0.0' })],
    ['npm install', manifest({})],
  ])('%s replaces the packages of %j, not the dot entries', async (_, text) => {
    const project = await withOwnEntries();
    project.write('/package.json', text);
    expect((await project.shell.run('npm install')).exitCode).toBe(0);
    await project.state.quiesce();

    expect(mine(project)).toEqual([...OWN].sort());
    expect(project.claimsInstall()).toBe(true);
    // The next open finds them where they were.
    expect(await project.open()).toMatchObject({ outcome: 'existing' });
    expect(mine(project)).toEqual([...OWN].sort());
  });

  it('the tree of another project at this root stays as it is', async () => {
    const project = await withOwnEntries();
    const record = JSON.parse(decode(project.claims.read(ROOT)!));
    project.claims.write(ROOT, encode(JSON.stringify({ ...record, slug: 'another' })), {
      mkdirTree: false,
    });
    const before = mine(project);
    expect(await project.open()).toMatchObject({ outcome: 'existing' });
    expect(mine(project)).toEqual(before);
  });

  it.each([
    ['its own', 'saved'],
    ["another project's", 'another'],
  ])('an open without a lock over %s tree leaves it as it is', async (_, slug) => {
    const project = await savedProject();
    project.write('/package.json', manifest({ ms: '2.0.0' }));
    // The tree of kleur stands: the open leaves it.
    expect(await project.open()).toMatchObject({ outcome: 'existing' });
    await project.state.quiesce();
    const record = JSON.parse(decode(project.claims.read(ROOT)!));
    project.claims.write(ROOT, encode(JSON.stringify({ ...record, slug })), { mkdirTree: false });
    project.authority.rmSync(`${ROOT}/package-lock.json`, { force: true });
    project.write('/package.json', manifest({ ms: '^2.0.0' }));
    const before = project.tree();

    project.faults.offline = true;
    expect(packageRestoreFailure(await project.open())).toBeUndefined();
    project.faults.offline = false;

    expect(await project.open()).toMatchObject({ outcome: 'existing' });
    expect(project.tree()).toEqual(before);
  });

  it("an open of another project leaves this one's tree as it is", async () => {
    const project = await savedProject({ runsScripts: true });
    const { authority, faults, shell, state, links, write } = project;
    const another = () =>
      state.activateAndEnsure({
        ...currentWorkbenchPackageConfig(SAVED, ROOT, links),
        slug: 'another',
      });
    write('/package.json', manifest({ ms: '2.0.0' }));
    expect((await shell.run('npm install')).exitCode).toBe(0);
    await state.quiesce();
    expect(project.tree()).toHaveProperty(['/node_modules/.package-lock.json']);
    write('/node_modules/.own', 'mine');
    authority.rmSync(`${ROOT}/package-lock.json`, { force: true });
    write('/package.json', manifest({ ms: '^2.0.0' }));
    const before = project.tree();
    faults.offline = true;
    for (let time = 0; time < 2; time++) {
      expect(packageRestoreFailure(await another())).toBeUndefined();
      await state.quiesce();
    }
    faults.offline = false;

    // The tree stands: no open takes it for its own or replaces it.
    expect(await another()).toMatchObject({ outcome: 'existing' });
    expect(project.tree()).toEqual(before);
  });

  const overAnotherTree = async ({
    failed,
    runsScripts,
    next,
  }: { failed: string; runsScripts: boolean; next: string }) => {
    const project = await savedProject({ runsScripts });
    const { authority, faults, shell, state, links, write } = project;
    const config = () => ({
      ...currentWorkbenchPackageConfig(SAVED, ROOT, links),
      slug: 'another',
    });
    write('/package.json', manifest({ ms: '2.0.0' }));
    expect((await shell.run('npm install')).exitCode).toBe(0);
    await state.quiesce();
    write('/node_modules/.own', 'mine');
    authority.rmSync(`${ROOT}/package-lock.json`, { force: true });
    const wanted = manifest({ ms: '^2.0.0' });
    write(
      '/package.json',
      failed.includes('un') ? manifest({ ms: '^2.0.0', kleur: '4.1.5', debug: '1' }) : wanted,
    );
    const deferred = { kind: 'install' } as const;
    await state.activateAndEnsure({
      ...config(),
      fromScratch: true,
      firstMaterialization: deferred,
    });
    faults.offline = true;
    for (let time = 0; time < 2; time++) {
      expect((await shell.run(failed)).exitCode).not.toBe(0);
      await state.quiesce();
    }
    expect(project.tree()).toHaveProperty(['/node_modules/.own'], 'mine');
    faults.offline = false;

    write('/package.json', wanted);
    if (next === 'an open') {
      // The tree stands: the open leaves it as the failed commands did.
      const before = project.tree();
      expect(await state.activateAndEnsure(config())).toMatchObject({ outcome: 'existing' });
      expect(project.tree()).toEqual(before);
      return;
    }
    expect((await shell.run(next)).exitCode).toBe(0);
    const files = project.tree();
    const { packages } = JSON.parse(files['/package-lock.json']!);
    expect(packages['node_modules/ms'].version).toBe('2.1.3');
    expect(files['/node_modules/.own']).toBeUndefined();
  };
  const FAILED = ['npm install kleur', 'npm uninstall kleur', 'npm ci'].flatMap((failed) =>
    [false, true].map((runsScripts) => ({ failed, runsScripts })),
  );
  it.each(FAILED.map((row) => ({ ...row, next: 'npm install' })))(
    "$failed fails over another project's tree (its record: $runsScripts), $next replaces it",
    overAnotherTree,
  );
  it.each(FAILED.map((row) => ({ ...row, next: 'an open' })))(
    "$failed fails over another project's tree (its record: $runsScripts), then $next leaves it",
    overAnotherTree,
  );

  it.each([false, true])(
    'npm install <name> fails over its own tree (with a record: %s): nothing changes, the next install keeps it',
    async (runsScripts) => {
      const project = await savedProject({ runsScripts });
      const { faults, shell, state, write } = project;
      write('/package.json', manifest({ ms: '2.0.0' }));
      expect((await shell.run('npm install')).exitCode).toBe(0);
      await state.quiesce();
      write('/node_modules/ms/index.js', 'patched');
      project.authority.mkdirSync(`${ROOT}/node_modules/own`, { recursive: true });
      write('/node_modules/own/index.js', 'mine');
      const before = project.tree();
      faults.offline = true;
      expect((await shell.run('npm install debug')).exitCode).not.toBe(0);
      await state.quiesce();
      expect(project.tree()).toEqual(before);
      faults.offline = false;
      expect((await shell.run('npm install')).exitCode).toBe(0);
      const { '/node_modules/ms/index.js': patched, ...rest } = before;
      expect(project.tree()).toMatchObject(runsScripts ? before : rest);
    },
  );

  it.each(['another', 'saved'])(
    'an npm install of another project fails over its own tree, then %s opens and leaves it',
    async (slug) => {
      const project = await savedProject();
      const { authority, faults, shell, state, links, write } = project;
      const open = (as: string) =>
        state.activateAndEnsure({ ...currentWorkbenchPackageConfig(SAVED, ROOT, links), slug: as });
      expect((await shell.run('npm install')).exitCode).toBe(0);
      await state.quiesce();
      write('/package.json', manifest({ ms: '2.0.0' }));
      // The tree stands: an open leaves it, whoever opens.
      expect(await open('another')).toMatchObject({ outcome: 'existing' });
      await state.quiesce();
      write('/node_modules/.own', 'mine');
      authority.rmSync(`${ROOT}/package-lock.json`, { force: true });
      faults.offline = true;
      expect((await shell.run('npm install')).exitCode).not.toBe(0);
      await state.quiesce();
      faults.offline = false;
      write('/package.json', manifest({ ms: '^2.0.0' }));
      const before = project.tree();

      expect(await open(slug)).toMatchObject({ outcome: 'existing' });
      expect(project.tree()).toEqual(before);
      expect(project.tree()['/node_modules/.own']).toBe('mine');
    },
  );

  it.each(['a file', 'a link'])(
    'reopened after npm install <pkg>, the lock being %s: that install is on record',
    async (lock) => {
      const project = await savedProject();
      const { authority, write } = project;
      if (lock === 'a link') {
        write('/src/lock.json', decode(authority.readFileBytesSync(`${ROOT}/package-lock.json`)));
        link('/package-lock.json', 'src/lock.json')(project);
      }
      expect(await project.open()).toMatchObject({ outcome: 'existing' });
      expect((await project.shell.run('npm install ms@2.0.0')).exitCode).toBe(0);
      await project.state.quiesce();
      const before = userFiles(project);

      expect(await project.open()).toMatchObject({ outcome: 'existing' });
      expect(userFiles(project)).toEqual(before);
      expect(project.claimsInstall()).toBe(true);
    },
  );
});

/** The lock rifty writes for `dependencies` in such a tab. */
async function lockMadeIn(
  runtimeTier: 'coi' | 'no-coi',
  dependencies: Record<string, string>,
): Promise<string> {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/other', { recursive: true });
  await vfs.writeFile('/other/package.json', manifest(dependencies));
  const registry = vendoredRegistry(undefined, undefined, companions);
  await install({ vfs, cwd: '/other', runtimeTier, registry });
  return vfs.readFileText('/other/package-lock.json');
}

describe('reopened after npm ci over a lock that says otherwise what stands in for a package', () => {
  const dependencies = { esbuild: '0.28.0' };
  it.each<[string, () => Promise<string>]>([
    ['made in a tab without isolation', () => lockMadeIn('no-coi', dependencies)],
    [
      'made by a rifty with another catalog',
      async () =>
        (await lockMadeIn('coi', dependencies)).replace(
          /("catalog": \{[^}]*"digest": ")[^"]*/g,
          `$1${'0'.repeat(64)}`,
        ),
    ],
    [
      // npm 11.21.3 drops the package nobody needs and keeps the field.
      'that npm wrote again after rifty',
      async () => {
        const lock = JSON.parse(await lockMadeIn('coi', dependencies));
        Reflect.deleteProperty(lock.packages, 'node_modules/esbuild-wasm');
        return `${JSON.stringify(lock, null, 2)}\n`;
      },
    ],
  ])('%s: programs start with what is installed here', async (_, made) => {
    const project = await savedProject();
    const lock = await made();
    expect(JSON.parse(lock).rifty.shadowSubstitutions.applied).toHaveLength(1);
    project.write('/package.json', manifest(dependencies));
    project.write('/package-lock.json', lock);
    const { exitCode, stderr } = await project.shell.run('npm ci');
    expect(exitCode, stderr).toBe(0);
    await project.state.quiesce();

    expect(await project.open()).toMatchObject({ outcome: 'existing' });
    const { snapshot, commit } = await project.state.reserveChildAdmission(`${ROOT}/src/main.js`);
    commit();
    expect(snapshot.runtimeBindings).toEqual([]);
    expect(project.tree()['/package-lock.json']).toBe(lock);
  });
});

it.each(['online', 'offline', 'offline without cached archives'])(
  'a project saved with import launchers in .bin opens with its edits and npm install, %s, installs only its packages anew',
  async (network) => {
    const project = await savedProject();
    const { authority, links, claims } = project;
    const bin = `${ROOT}/node_modules/.bin/esbuild`;
    project.write('/package.json', manifest({ esbuild: '0.28.0' }));
    expect((await project.shell.run('npm install')).exitCode).toBe(0);
    await project.state.quiesce();
    // As an earlier rifty left it.
    const launcher = "#!/usr/bin/env node\nimport('../esbuild/bin/esbuild');\n";
    authority.rmSync(bin, {});
    authority.writeFileSync(bin, encode(launcher));
    const stamp = JSON.parse(decode(claims.read(ROOT)!));
    const installArtifactIdentity = `sha256:${'f'.repeat(64)}`;
    claims.write(ROOT, encode(JSON.stringify({ ...stamp, installArtifactIdentity })), {
      mkdirTree: false,
    });
    project.write('/src/main.js', 'an edit\n');
    const lock = decode(authority.readFileBytesSync(`${ROOT}/package-lock.json`));
    project.faults.offline = network !== 'online';
    const isCached = network !== 'offline without cached archives';
    if (!isCached) authority.rmSync(TARBALL_CACHE_ROOT, { recursive: true });

    // The tree stands: the open leaves it and its command; the user's npm install repairs it.
    expect(await project.open()).toMatchObject({ outcome: 'existing' });
    await project.state.quiesce();
    expect(decode(authority.readFileBytesSync(bin))).toBe(launcher);
    const typed = await project.shell.run('npm install');
    await project.state.quiesce();
    if (isCached) expect(typed.exitCode, typed.stderr).toBe(0);
    else {
      expect(typed.exitCode).not.toBe(0);
      expect(decode(authority.readFileBytesSync(bin))).toBe(launcher);
      project.faults.offline = false;
      expect((await project.shell.run('npm install')).exitCode).toBe(0);
      await project.state.quiesce();
    }
    expect(links.readlinkSync(bin)).toBe('../esbuild/bin/esbuild');
    expect(decode(links.readFileBytesSync(bin))).toContain('#!/usr/bin/env node');
    expect(decode(authority.readFileBytesSync(`${ROOT}/src/main.js`))).toBe('an edit\n');
    expect(decode(authority.readFileBytesSync(`${ROOT}/package-lock.json`))).toBe(lock);
    expect(await project.open()).toMatchObject({ outcome: 'existing' });
  },
);

it.each(['npm ci', 'npm install'])(
  '%s over a lock with packages the project no longer has succeeds',
  async (line) => {
    const project = await savedProject();
    project.write('/package.json', manifest({}));
    const lock = '../../../../tests/registry-locks/bu-vite8/package-lock.json';
    project.write('/package-lock.json', readFileSync(new URL(lock, import.meta.url), 'utf8'));
    const { exitCode, stderr } = await project.shell.run(`${line} --ignore-scripts`);
    expect(exitCode, stderr).toBe(0);
    await project.state.quiesce();
  },
);
