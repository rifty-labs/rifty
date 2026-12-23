/** ADR-0635: whatever keeps an open from restoring packages, the project opens and is not touched. */
import { readFileSync } from 'node:fs';
import { type InstallOptions, install } from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import type { PersistFailureReport } from '@riftydev/vfs';
import {
  LinkResolvingFsSync,
  createMemoryFs,
  resetSyncMirror,
  setSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installStampPath } from '../glue/install-stamp.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { defineNodeCliProject, inspectProjectDefinition } from '../workbench/project-definition.ts';
import { packageRestoreFailure } from '../workbench/project-materialization.ts';
import { createOwnerPackageState } from './owner-package-state.ts';
import { followingOwnerAuthority } from './owner-vfs-authority-view.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { vendoredRegistry } from './vendored-registry.test-fixture.ts';
import { currentWorkbenchPackageConfig } from './workbench-package-config.ts';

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

afterEach(resetSyncMirror);

/** A project saved with kleur installed, real installer and packages; `flush` and network can fail. */
async function savedProject() {
  const pair = createMemoryFs();
  const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(pair.fsSync, {
    ownerEpoch: 'owner-package-restore-failure',
    initialRoots: ['/'],
  });
  // As the owner runtime: packages see the store through its links.
  const links = new LinkResolvingFsSync(authority);
  setSyncMirror(links, { async: new SyncMirrorVfs() });
  const faults: { offline: boolean; flush: PersistFailureReport | undefined; fullAt: string } = {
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
  const state = createOwnerPackageState({
    vfs: new SyncMirrorVfs(),
    fsSync: followingOwnerAuthority(authority, links),
    installStampClaims,
    // `fullAt`: the claim fits, then the new tree is written and this path does not.
    flush: async () =>
      faults.flush ??
      (faults.fullAt !== '' && authority.existsSync(`${ROOT}/node_modules/ms`)
        ? fullStorage()
        : { failures: [], total: 0 }),
    nodeWorkerRuntimeEnv: {},
    log: () => {},
    registry: vendoredRegistry(undefined, () => faults.offline),
    install: (options) => install(options as InstallOptions),
    onPackagesRestored,
    resolverUrl: () => undefined,
    resolverBundleBaseUrl: () => undefined,
    resolverPin: () => undefined,
  });
  const write = (path: string, text: string) =>
    authority.writeFileSync(`${ROOT}${path}`, encode(text));
  // As the owner runtime does: the config comes from the disk, else from the definition.
  const open = () => state.activateAndEnsure(currentWorkbenchPackageConfig(SAVED, ROOT, authority));
  const tree = () => {
    const files: Record<string, string> = {};
    const walk = (dir: string) => {
      for (const { name, isDirectory } of authority.readdirSync(dir)) {
        const path = `${dir}/${name}`;
        if (path === installStampPath(ROOT)) continue;
        if (isDirectory) walk(path);
        else files[path.slice(ROOT.length)] = decode(authority.readFileBytesSync(path));
      }
    };
    walk(ROOT);
    return files;
  };
  const shell = new Shell({ cwd: ROOT });
  shell.registerCommand(
    'npm',
    state.createNpmCommand(async () => 0),
  );
  const claimsInstall = () => authority.existsSync(installStampPath(ROOT));
  authority.mkdirSync(`${ROOT}/src`, { recursive: true });
  write('/package.json', KLEUR);
  write('/src/main.js', 'user source\n');
  expect(await open()).toMatchObject({ outcome: 'installed' });
  await state.quiesce();
  expect(claimsInstall()).toBe(true);
  return { authority, claimsInstall, faults, onPackagesRestored, open, shell, state, tree, write };
}

type Saved = Awaited<ReturnType<typeof savedProject>>;

const FAILURES: readonly {
  readonly name: string;
  readonly damage: (project: Saved) => void;
  readonly says: RegExp;
  readonly fix: (project: Saved) => void;
}[] = [
  ...['8.0.16', '7.3.6'].map((version) => ({
    name: `a lock 0.12.0 wrote for Vite ${version}`,
    damage: ({ write }: Saved) => {
      write('/package.json', manifest({ vite: version }));
      write('/package-lock.json', savedBy(version));
    },
    says: /^EBROKENLOCK: .*no longer replays.*Delete package-lock\.json and run install again.*versions may change\)\.$/,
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
    name: 'a lock with a damaged trace, whose own message names no way out',
    damage: ({ write }) =>
      write(
        '/package-lock.json',
        savedBy('7.3.6').replace(/"protocol": [^,]+,/, '"protocol": "bad",'),
      ),
    says: /trace is malformed.*In the terminal: rm -f package-lock\.json && npm install \(/,
    fix: ({ authority }) => authority.rmSync(`${ROOT}/package-lock.json`, { force: true }),
  },
  {
    name: 'a manifest without packages that the installer refuses',
    damage: ({ write }) =>
      write('/package.json', '{"private":true,"overrides":{"kleur":{"ms":"2.0.0"}}}\n'),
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
    damage: ({ write }) => write('/package.json', manifest({ kleur: '^99.0.0' })),
    says: /No matching version for kleur@\^99\.0\.0/,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
  {
    name: 'a package.json that is not JSON',
    damage: ({ write }) => write('/package.json', '{ "name": '),
    says: /package\.json at \/package\.json is not valid JSON/,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
  {
    name: 'a package.json that is JSON but no manifest',
    damage: ({ write }) => write('/package.json', '[]\n'),
    says: /package\.json at \/package\.json must be an object/,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
  {
    name: 'a package.json with a range of the wrong type',
    damage: ({ write }) => write('/package.json', '{"name":"saved","dependencies":{"kleur":4}}\n'),
    says: /npm-client\.package-json\.dependencies/,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
  {
    name: 'a deleted package.json',
    damage: ({ authority }) => authority.rmSync(`${ROOT}/package.json`, { force: true }),
    says: /^package\.json is missing\./,
    fix: ({ write }) => write('/package.json', KLEUR),
  },
];

describe('a saved project whose packages cannot be restored', () => {
  it.each(FAILURES)(
    '$name: opens untouched, unclaimed, and npm install repairs it',
    async (row) => {
      const project = await savedProject();
      row.damage(project);
      project.write('/node_modules/kleur/stale.js', 'of the old tree\n');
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

  it.each(['open', 'terminal'])(
    'every dependency removed, %s: an empty tree and lock, though the old lock has another catalog',
    async (surface) => {
      const project = await savedProject();
      project.write('/package-lock.json', savedBy('7.3.6'));
      project.write('/package.json', '{"private":true}\n');

      if (surface === 'open')
        expect(await project.open()).toMatchObject({ outcome: 'installed', packages: [] });
      else expect((await project.shell.run('npm install')).exitCode).toBe(0);
      await project.state.quiesce();

      expect(project.tree()['/node_modules/kleur/package.json']).toBeUndefined();
      expect(Object.keys(JSON.parse(project.tree()['/package-lock.json']!).packages)).toEqual(['']);
      expect(project.claimsInstall()).toBe(true);
    },
  );

  it('an open installs from a manifest only npm accepts and does not rewrite it', async () => {
    const project = await savedProject();
    // `""` is npm's "any version"; the session config takes only explicit ranges.
    const anyVersion = '\uFEFF{"name":"saved","dependencies":{"kleur":""}}\n';
    project.write('/package.json', anyVersion);

    expect(await project.open()).toMatchObject({ outcome: 'installed' });

    expect(project.authority.readFileBytesSync(`${ROOT}/package.json`)).toEqual(encode(anyVersion));
    await project.state.quiesce();
    expect(await project.open()).toMatchObject({ outcome: 'existing' });
  });

  it('a later open restores the packages once the cause is gone, and has nobody to notify', async () => {
    const project = await savedProject();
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
    await project.open();

    expect((await project.shell.run('npm install')).stdout).toContain('no dependencies to install');

    expect(project.claimsInstall()).toBe(false);
    expect(project.onPackagesRestored).not.toHaveBeenCalled();
  });

  it('an emptied manifest the installer refuses leaves the lock alone, mode included', async () => {
    const project = await savedProject();
    project.write('/package.json', '{"private":true,"overrides":{"kleur":{"ms":"2.0.0"}}}\n');
    project.authority.chmodSync(`${ROOT}/package-lock.json`, 0o600);
    const before = project.authority.statSync(`${ROOT}/package-lock.json`);

    expect(packageRestoreFailure(await project.open())).toMatch(/package-json\.overrides/);

    expect(project.authority.statSync(`${ROOT}/package-lock.json`)).toEqual(before);
  });

  it.each(['/src/data.json', '/package.json'])(
    'an emptied manifest and a lock that links to %s: the link is replaced, its target is not written',
    async (target) => {
      const project = await savedProject();
      const { authority } = project;
      project.write('/package.json', '{"private":true}\n');
      project.write('/src/data.json', '{"some":"user data"}\n');
      authority.rmSync(`${ROOT}/package-lock.json`, { force: true });
      authority.symlinkSync(`.${target}`, `${ROOT}/package-lock.json`);
      const before = authority.readFileBytesSync(`${ROOT}${target}`);

      expect(await project.open()).toMatchObject({ outcome: 'installed', packages: [] });

      expect(authority.readFileBytesSync(`${ROOT}${target}`)).toEqual(before);
      expect(authority.lstatSync(`${ROOT}/package-lock.json`).isFile).toBe(true);
    },
  );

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

  it('storage that cannot take the claim: opens, says so, writes nothing', async () => {
    const project = await savedProject();
    const wanted = manifest({ kleur: '4.1.5', ms: '2.0.0' });
    project.write('/package.json', wanted);
    project.faults.flush = {
      failures: [
        { path: installStampPath(ROOT), op: 'write', message: 'QuotaExceededError: no space' },
      ],
      total: 1,
    };
    const before = project.tree();

    const acquired = await project.open();

    expect(packageRestoreFailure(acquired)).toMatch(
      /^Storage did not take the install record: .*not durable\. In the terminal: npm install/,
    );
    expect(project.tree()).toEqual(before);
    expect(project.onPackagesRestored).not.toHaveBeenCalled();

    project.write('/node_modules/kleur/stale.js', 'of the old tree\n');
    project.faults.flush = undefined;
    expect((await project.shell.run('npm install')).exitCode).toBe(0);
    expect(project.tree()['/node_modules/kleur/stale.js']).toBeUndefined();
  });

  it('storage that takes the new tree but not the record of it: the notice names the cause', async () => {
    const project = await savedProject();
    project.write('/package.json', manifest({ kleur: '4.1.5', ms: '2.0.0' }));
    project.faults.fullAt = installStampPath(ROOT);

    expect(packageRestoreFailure(await project.open())).toMatch(
      /^Packages were not saved: the install stamp failed to persist .*QuotaExceededError/,
    );
  });

  it('storage that takes the claim but not the new tree: opens, says so until an install is kept', async () => {
    const project = await savedProject();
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
