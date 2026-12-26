import { readFile } from 'node:fs/promises';
import {
  type InstallResult,
  type InstallScriptHost,
  RegistryClient,
  type VersionManifest,
} from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import type { PersistFailureReport, VfsMutationIntent } from '@riftydev/vfs';
import { LinkResolvingVfs, createMemoryFs, linkView } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createGuestLayout } from '../workers/guest-layout.ts';
import { createOwnerVfsAuthorityComposition } from '../workers/owner-vfs-authority.ts';
import { createProjectTerminalNamespace } from '../workers/project-terminal-namespace.ts';
import { createWorkbenchProjectVfs } from '../workers/workbench-project-vfs.ts';
import { installArtifactIdentity } from './install-artifact-identity.ts';
import { installBesideOthers } from './install-beside-others.ts';
import { createInstallStampAuthority } from './install-stamp-authority.ts';
import { createTestNpmPackageAcquisitionAuthority } from './npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from './npm-shell-command.ts';
import { createPackageMutationExecutor, staysOutOfInstall } from './package-mutation-executor.ts';

const ROOT = '/projects/app';
const PROJECT = { projectId: 'app', root: ROOT, slug: ROOT, identity: installArtifactIdentity };
const MANIFEST = { name: 'app', version: '1.0.0', dependencies: { ms: '2.0.0' } };
const INDEX = `${ROOT}/node_modules/ms/index.js`;
const registry = new URL('../../../../tests/integration/fixtures/registry/', import.meta.url);

/** Where an install stops until it is let on. */
function stop() {
  let reached!: () => void;
  let goOn!: () => void;
  const there = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const on = new Promise<void>((resolve) => {
    goOn = resolve;
  });
  const pass = () => {
    reached();
    return on;
  };
  return { there, goOn, pass };
}

async function app(manifest: object = MANIFEST) {
  const { vfs: store, fsSync } = createMemoryFs();
  const vfs = new LinkResolvingVfs(store, linkView(fsSync));
  const text = (value: unknown) =>
    value instanceof Uint8Array
      ? value
      : new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
  fsSync.mkdirSync(`${ROOT}/src`, { recursive: true });
  fsSync.mkdirSync('/other/node_modules', { recursive: true });
  fsSync.writeFileSync(`${ROOT}/package.json`, text(manifest));
  const composition = createOwnerVfsAuthorityComposition(fsSync, {
    ownerEpoch: 'owner',
    initialRoots: ['/'],
  });
  const { authority: owner, installStampClaims, appliedMutations } = composition;
  const stamps = createInstallStampAuthority({ vfs, fsSync: owner, claimIo: installStampClaims });
  const download = stop();
  const placing = stop();
  const locking = stop();
  const saved = stop();
  // As in the product: the installer writes through the owner, which numbers each change.
  const own = linkView(owner);
  vfs.writeFile = async (path, data) => {
    if (path === INDEX) await placing.pass();
    own.writeFileSync(path, text(data));
    if (slowLock && path === `${ROOT}/package-lock.json`) await locking.pass();
  };
  vfs.mkdir = async (path, options) => own.mkdirSync(path, { ...options });
  vfs.rm = async (path, options) => own.rmSync(path, { ...options });
  vfs.chmod = async (path, mode) => own.chmodSync(path, mode);
  const ms = JSON.parse(
    await readFile(new URL('ms-2.0.0.json', registry), 'utf8'),
  ) as VersionManifest;
  const tarball = new Uint8Array(await readFile(new URL('ms-2.0.0.tgz', registry)));
  const answer = {
    asked: () => {},
    tarball: (): Response => new Response(tarball.slice().buffer),
  };
  const saving: string[] = [];
  let slowDisk = false;
  let slowLock = false;
  const deps = {
    vfs,
    flush: async () => {
      if (slowDisk) await saved.pass();
      return { failures: [], total: 0 } as unknown as PersistFailureReport;
    },
    holdSaving: () => {
      saving.push('held');
      return () => {
        if (saving.at(-1) === 'held') saving.push('released');
      };
    },
    registry: new RegistryClient({
      baseUrl: 'packument:',
      maxRetries: 0,
      fetch: async (url) => {
        answer.asked();
        if (url === 'packument:/ms')
          return Response.json({ name: 'ms', versions: { '2.0.0': ms } });
        if (url !== ms.dist.tarball) throw new Error(`unexpected registry URL: ${url}`);
        await download.pass();
        return answer.tarball();
      },
    }),
  };
  const packages = createTestNpmPackageAcquisitionAuthority(deps, {
    stamps,
    reset: async () => {},
  });
  const mutations = createPackageMutationExecutor({
    packages,
    fs: owner,
    assertPortablePaths: (paths) => owner.assertPortablePaths(paths),
    activeProject: () => PROJECT,
  });
  /** What a program's writes, the page's saves and git's reads go through. */
  const project = () => {
    const opened = createWorkbenchProjectVfs({
      ...{ projectRoot: ROOT, publicRoot: '/home/project', authority: owner, appliedMutations },
      ...{ packageMutations: mutations, durability: 'ephemeral', emit: () => {} },
      fatal: (error) => {
        throw error;
      },
    });
    opened.publishSnapshot();
    return opened;
  };
  const npm = (line: string, options: { cwd?: string; signal?: AbortSignal } = {}) => {
    const shell = new Shell({ cwd: options.cwd ?? ROOT, fileSystem: fsSync });
    shell.registerCommand(
      'npm',
      createNpmShellCommand({ ...deps, packageAcquisitionAuthority: packages }),
    );
    return shell.run(`npm ${line}`, options.signal ? { signal: options.signal } : {});
  };
  /** As a program writes: through the owner's guard. */
  const write = (path: string, value: unknown) =>
    mutations.guardedMutation([{ kind: 'write', path }], async () =>
      linkView(owner).writeFileSync(path, text(value)),
    );
  /** A lock of this project, made by an install of its own; and a tree with something else in it. */
  const locked = async () => {
    const made = await app(manifest);
    made.download.goOn();
    made.placing.goOn();
    await installed(made.npm('install'));
    const lock = await made.vfs.readFileText(`${ROOT}/package-lock.json`);
    fsSync.writeFileSync(`${ROOT}/package-lock.json`, text(lock));
    fsSync.mkdirSync(`${ROOT}/node_modules/old`, { recursive: true });
    return lock;
  };
  return {
    locked,
    ...{ vfs, fsSync, owner, stamps, packages, mutations, npm, write, answer, saving, project },
    download,
    placing,
    locking,
    saved,
    /** From now on the install stands still once its lock is written. */
    slowLock: () => {
      slowLock = true;
    },
    /** From now on what is written is on the disk only when `saved` goes on. */
    slowDisk: () => {
      slowDisk = true;
    },
    status: async () => (await stamps.check({ root: ROOT, slug: ROOT })).status,
    manifest: async () => JSON.parse(await vfs.readFileText(`${ROOT}/package.json`)),
  };
}

/** `work` does not end while the install stands still: nothing else is left to run. */
async function waits(work: Promise<unknown>): Promise<void> {
  let ended = false;
  const end = () => {
    ended = true;
  };
  void work.then(end, end);
  for (let turn = 0; turn < 50; turn += 1) await new Promise(setImmediate);
  expect(ended).toBe(false);
}

const installed = async (install: ReturnType<Shell['run']>) => {
  const { exitCode, stderr } = await install;
  expect(exitCode, stderr).toBe(0);
};

describe('beside an install, while it downloads', () => {
  it('files are written and processes start, one at a time', async () => {
    const run = await app();
    const install = run.npm('install');
    await run.download.there;
    const slow = stop();
    const first = run.mutations.guardedMutation(
      [{ kind: 'write', path: `${ROOT}/src/a.js` }],
      slow.pass,
    );
    await slow.there;
    const second = run.write(`${ROOT}/src/b.js`, 'b');
    const child = run.packages.reserveChildAdmission(ROOT);
    await waits(Promise.race([second, child]));
    slow.goOn();
    await first;
    await second;
    (await child).commit();
    run.download.goOn();
    run.placing.goOn();
    await installed(install);
    expect(await run.vfs.readFileText(`${ROOT}/src/b.js`)).toBe('b');
  });

  it('another install and a reset wait for the finished tree', async () => {
    const run = await app();
    const install = run.npm('install');
    await run.download.there;
    run.fsSync.writeFileSync('/other/package.json', new TextEncoder().encode('{"name":"other"}'));
    const other = run.npm('install', { cwd: '/other' });
    await waits(other);
    let reset = false;
    const resetting = run.mutations.reset({ root: ROOT }, async () => {
      reset = true;
      expect(await run.vfs.exists(INDEX)).toBe(true);
      return { status: 'noop' };
    });
    await waits(resetting);
    expect(reset).toBe(false);
    run.download.goOn();
    run.placing.goOn();
    await installed(install);
    await installed(other);
    await resetting;
  });

  it('saving the project waits for the finished tree', async () => {
    const run = await app();
    const install = run.npm('install');
    await run.download.there;
    const target = { ...PROJECT, projectId: 'saved', root: '/saved', slug: '/saved' };
    let whole: boolean | undefined;
    const saving = run.packages
      .projectSave({ source: PROJECT, target }, async () => {
        whole = await run.vfs.exists(`${ROOT}/package-lock.json`);
      })
      // It copied nothing.
      .catch(() => {});
    await waits(saving);
    run.download.goOn();
    run.placing.goOn();
    await installed(install);
    await saving;
    expect(whole).toBe(true);
  });

  it.each([
    ['install', 'package.json', { name: 'mine' }],
    ['install ms@2.0.0', 'package.json', { name: 'mine' }],
    ['install', 'package-lock.json', { lockfileVersion: 3, packages: {} }],
    ['ci', 'package-lock.json', { lockfileVersion: 3, packages: {} }],
    ['ci', 'node_modules/mine', { mine: true }],
  ])('npm %s: what is written to %s lands after it, whole', async (line, name, value) => {
    const run = await app();
    await run.locked();
    const install = run.npm(line);
    await run.download.there;
    const path = `${ROOT}/${name}`;
    const waited = run.write(path, value);
    await waits(waited);
    run.download.goOn();
    run.placing.goOn();
    await installed(install);
    await waited;
    expect(JSON.parse(await run.vfs.readFileText(path))).toEqual(value);
    expect(await run.vfs.exists(INDEX)).toBe(true);
    await run.packages.quiesce();
    if (name === 'package.json') expect(await run.status()).not.toBe('trusted');
  });

  it.each(['install', 'install ms@2.0.0', 'ci'])(
    'npm %s: the project renamed meanwhile goes with its whole tree, one begun at its place is left alone',
    async (line) => {
      const run = await app();
      await run.locked();
      const install = run.npm(line);
      await run.download.there;
      const intent = { kind: 'rename', sourcePath: ROOT, targetPath: '/old' } as const;
      const renamed = run.mutations.guardedMutation([intent], async () =>
        run.owner.renameSync(ROOT, '/old'),
      );
      const made = run.mutations.guardedMutation([{ kind: 'mkdir', path: ROOT }], async () =>
        run.owner.mkdirSync(ROOT, {}),
      );
      const manifest = { name: 'new', dependencies: { ms: '2.0.0' } };
      const written = run.write(`${ROOT}/package.json`, manifest);
      run.download.goOn();
      run.placing.goOn();
      await installed(install);
      await Promise.all([renamed, made, written]);
      await run.packages.quiesce();
      expect(await run.manifest()).toEqual(manifest);
      expect(await run.vfs.exists(`${ROOT}/node_modules`)).toBe(false);
      expect(await run.vfs.exists('/old/node_modules/ms/index.js')).toBe(true);
      expect(await run.status()).not.toBe('trusted');
    },
  );

  it.each(['cancelled', 'cancelled twice', 'refused by the registry'])(
    '%s: the tree is as it was, and what waited goes on',
    async (how) => {
      const run = await app();
      const cancel = new AbortController();
      const install = run.npm('install', { signal: cancel.signal });
      await run.download.there;
      run.fsSync.mkdirSync(`${ROOT}/node_modules`, {});
      const reset = run.mutations.reset({ root: ROOT }, async () => ({ status: 'noop' }));
      const written = run.write(`${ROOT}/node_modules/mine`, 'mine');
      await waits(Promise.race([reset, written]));
      // The registry never answers one that is stopped.
      if (how.startsWith('cancelled')) cancel.abort(new Error('^C'));
      if (how === 'cancelled twice') cancel.abort(new Error('^C again'));
      if (how === 'refused by the registry') {
        run.answer.tarball = () => new Response('no', { status: 404 });
        run.download.goOn();
      }
      expect((await install).exitCode).not.toBe(0);
      await Promise.all([reset, written]);
      expect(await run.vfs.exists(`${ROOT}/node_modules/ms`)).toBe(false);
      expect(await run.vfs.readFileText(`${ROOT}/node_modules/mine`)).toBe('mine');
    },
  );
});

describe('beside an install, once its lock is written', () => {
  // The first install of a starter puts its lock into the starter's commit after that: a Source
  // Control read in between named the lock as the user's change (#1609).
  it('a read of the whole project waits for the end', async () => {
    const run = await app();
    run.slowLock();
    const git = run.project();
    const lock = () => run.vfs.exists(`${ROOT}/package-lock.json`);
    const install = run.npm('install');
    await run.download.there;
    expect(await git.readConsistent(lock)).toBe(false);
    run.download.goOn();
    run.placing.goOn();
    await run.locking.there;
    const read = git.readConsistent(lock);
    await waits(read);
    run.locking.goOn();
    await installed(install);
    expect(await read).toBe(true);
  });
});

describe('beside an install', () => {
  const at = (path: string) => (path.startsWith('/') ? path : `${ROOT}/${path}`);
  const one = (kind: 'write' | 'rm' | 'mkdir', path: string): VfsMutationIntent => ({
    kind,
    path: at(path),
  });
  const two = (kind: 'rename' | 'copy', from: string, to: string): VfsMutationIntent => ({
    kind,
    sourcePath: at(from),
    targetPath: at(to),
  });
  const intents: [boolean, string, VfsMutationIntent][] = [
    [true, 'a file of the project', one('write', 'src/a.js')],
    [true, 'the manifest of a workspace package', one('write', 'packages/a/package.json')],
    [true, 'the tree of a workspace package', one('write', 'packages/a/node_modules/x/i.js')],
    [true, 'the tree of another project', one('write', '/other/node_modules/x.js')],
    [true, 'a name that starts as the tree’s', one('write', 'node_modules2')],
    [false, 'the link to the tree itself, removed', one('rm', 'deps')],
    [true, 'a rename outside', two('rename', 'src/a.js', 'src/b.js')],
    [false, 'package.json', one('write', 'package.json')],
    [false, 'the lock', one('write', 'package-lock.json')],
    [false, 'a file of the tree', one('write', 'node_modules/ms/readme.md')],
    [false, 'the tree removed', one('rm', 'node_modules')],
    [false, 'the project removed', one('rm', '')],
    [false, 'the project renamed', two('rename', '', '/moved')],
    [false, 'a rename into the tree', two('rename', 'src/a.js', 'node_modules/a.js')],
    [false, 'a rename out of the tree', two('rename', 'node_modules/mine', 'mine')],
    [true, 'a copy of the tree', two('copy', 'node_modules', '/copy')],
    [true, 'a copy of package.json', two('copy', 'package.json', 'src/backup.json')],
    [true, 'a directory copied to a new place', two('copy', 'src', 'dist')],
    [false, 'a directory copied over one there, which may hold links', two('copy', 'more', 'src')],
    // As `cp -r` from another mount reaches the queue.
    [false, 'a write onto a directory, which may hold links', one('write', 'src')],
    [false, 'a copy over a link in the tree, through a link', two('copy', 'src', 'deps/out')],
    [false, 'a write through a link elsewhere', one('write', 'way/a.js')],
    [false, 'a copy into the tree', two('copy', 'src/a.js', 'node_modules/a.js')],
    [false, 'a copy over package.json', two('copy', 'src/a.js', 'package.json')],
    [false, 'the tree through a link', one('write', 'deps/x.js')],
    [false, 'the tree through `..`', one('write', 'deps/mine/../x.js')],
    [false, 'package.json through a link', one('write', 'manifest')],
    [false, 'a package not there yet, through a link', one('write', 'soon/x.js')],
  ];
  it.each(
    (['download', 'placing'] as const).flatMap((part) =>
      intents.map(([passing, name, intent]) => [part, passing, name, intent] as const),
    ),
  )('%s, passes=%s: %s', async (part, passing, _name, intent) => {
    const run = await app();
    const { fsSync } = run;
    fsSync.mkdirSync(`${ROOT}/node_modules/mine`, { recursive: true });
    for (const [link, target] of [
      ['deps', 'node_modules'],
      ['manifest', 'package.json'],
      ['soon', 'node_modules/ms/lib'],
      ['node_modules/out', '../gone'],
      ['way', 'src'],
    ] as const)
      fsSync.symlinkSync(target, `${ROOT}/${link}`);
    const install = run.npm('install');
    await run.download.there;
    if (part === 'placing') run.download.goOn();
    await run[part].there;
    let ran = false;
    const asked = run.mutations.guardedMutation([intent], async () => {
      ran = true;
    });
    // A process starts: it finds the tree as it is.
    const child = run.packages.reserveChildAdmission(ROOT);
    (await child).commit();
    if (passing) await asked;
    else await waits(asked);
    expect(ran).toBe(passing);
    run.download.goOn();
    run.placing.goOn();
    await installed(install);
    await asked;
  });

  it('a parent of the project counts as the project, by a link too', () => {
    const { fsSync } = createMemoryFs();
    fsSync.mkdirSync('/work/team/app', { recursive: true });
    fsSync.symlinkSync('/work', '/short');
    const out = (path: string, root = '/work/team/app') =>
      staysOutOfInstall(fsSync, [{ kind: 'rename', sourcePath: path, targetPath: '/moved' }], root);
    for (const path of ['/work/team', '/work', '/short/team']) expect(out(path), path).toBe(false);
    expect(out('/work/team', '/short/team/app')).toBe(false);
    expect(out('/work/team/other')).toBe(true);
    expect(out('/work/tea')).toBe(true);
  });

  // A move to or from another mount reaches the queue as its project side alone.
  it.each([
    ['mv mine /tmp/app/package-lock.json', 'package-lock.json'],
    ['mv /tmp/app/package-lock.json backup', 'backup'],
  ])('%s, by a link in /tmp back to the project, waits: nothing is lost', async (line, left) => {
    const run = await app();
    const project = run.project();
    const namespace = createProjectTerminalNamespace({
      layout: createGuestLayout('/home/project', ROOT),
      fileSystem: run.owner,
      mutationGuard: project.mutationGuard,
    });
    const lock = JSON.stringify({ name: 'app', lockfileVersion: 3, packages: {} });
    const text = left === 'backup' ? lock : 'mine';
    const from = left === 'backup' ? 'package-lock.json' : 'mine';
    run.owner.writeFileSync(`${ROOT}/${from}`, new TextEncoder().encode(text));
    namespace.fileSystem.mkdirSync('/tmp', { recursive: true });
    namespace.fileSystem.symlinkSync('/home/project', '/tmp/app');
    const install = run.npm('install');
    await run.download.there;
    const shell = new Shell({
      cwd: '/home/project',
      fileSystem: namespace.fileSystem,
      mutationGuard: namespace.mutationGuard,
    });
    // The link leads there: a move that fails would be no wait.
    expect(namespace.fileSystem.existsSync('/tmp/app/package.json')).toBe(true);
    const moved = shell.run(line);
    await waits(moved);
    run.download.goOn();
    run.placing.goOn();
    await installed(install);
    await installed(moved);
    // Moved after the install: it is the lock npm wrote, or `mine` over it.
    const found = await run.vfs.readFileText(`${ROOT}/${left}`);
    expect(found).toContain(left === 'backup' ? 'node_modules/ms' : 'mine');
    expect(await run.vfs.exists(`${ROOT}/${from}`)).toBe(false);
    await project.close();
  });

  // Behind a link, its own or a parent's, what a write reaches may change meanwhile: all wait.
  it.each<[string, string, string]>([
    ['package-lock.json', 'src/lock.json', ''],
    ['package-lock.json', 'src/current', 'lock.json'],
    // As a program sees its own files: the owner has no such path.
    ['package-lock.json', '/home/project/src/lock.json', ''],
    ['package.json', 'src/current', 'package.json'],
    ['node_modules', 'src/current', 'modules'],
  ])('%s is a link to %s (%s): every write waits', async (name, target, further) => {
    const run = await app();
    const { fsSync } = run;
    const text = new TextEncoder().encode(JSON.stringify(MANIFEST));
    fsSync.mkdirSync(`${ROOT}/src/modules`, {});
    fsSync.writeFileSync(`${ROOT}/src/package.json`, text);
    if (further) fsSync.symlinkSync(further, `${ROOT}/src/current`);
    const install = run.npm('install');
    await run.download.there;
    fsSync.rmSync(`${ROOT}/${name}`, { force: true });
    fsSync.symlinkSync(target, `${ROOT}/${name}`);
    const sourcePath = `${ROOT}/src/next`;
    fsSync.symlinkSync('other', sourcePath);
    const targetPath = `${ROOT}/src/current`;
    const turned = run.mutations.guardedMutation(
      [{ kind: 'rename', sourcePath, targetPath }],
      async () => {},
    );
    const written = run.write(`${ROOT}/src/a.js`, 'a');
    await waits(Promise.race([turned, written]));
    run.download.goOn();
    run.placing.goOn();
    await install;
    await Promise.all([turned, written]);
  });

  it.each([
    ['a program', 'download'],
    ['a program', 'placing'],
    ['the page', 'download'],
    ['the page', 'placing'],
    ['an import', 'download'],
  ] as const)(
    'what %s writes to the tree in %s waits alone: other writes and reads go on',
    async (whose, part) => {
      const run = await app();
      const project = run.project();
      const install = run.npm('install');
      if (part === 'placing') run.download.goOn();
      await run[part].there;
      const path = `${ROOT}/package.json`;
      const data = new TextEncoder().encode(JSON.stringify({ ...MANIFEST, type: 'module' }));
      const waited =
        whose === 'a program'
          ? Promise.resolve(
              project.mutationGuard([{ kind: 'write', path }], () =>
                run.owner.writeFileSync(path, data),
              ),
            )
          : whose === 'an import'
            ? project.recoverableProjectReplace(
                () => {},
                () => {
                  run.owner.writeFileSync(path, data);
                  return { status: 'committed', value: undefined };
                },
              )
            : Promise.resolve(
                project.handleFrame({
                  type: 'rifty:owner-vfs-commit',
                  request: {
                    ...{ kind: 'write', operationId: 'save', path, data },
                    expectedVersion: run.owner.versionOf(path),
                  },
                }),
              );
      await waits(waited);
      // The page is told of what the install has written.
      await project.publicationBarrier();
      const own = `${ROOT}/src/a.js`;
      await project.mutationGuard([{ kind: 'write', path: own }], () =>
        run.owner.writeFileSync(own, data),
      );
      const read = () => [run.owner.existsSync(own), run.owner.readFileBytesSync(path)];
      expect(await project.readConsistent(read)).toEqual([
        true,
        new TextEncoder().encode(JSON.stringify(MANIFEST)),
      ]);
      await waits(waited);
      run.download.goOn();
      run.placing.goOn();
      await installed(install);
      await waited;
      expect(await run.manifest()).toMatchObject({ type: 'module' });
      await project.close();
    },
  );

  it.each(['download', 'placing'] as const)(
    'a save of the page and writes of a program that waited in %s land one after another',
    async (part) => {
      const run = await app();
      const project = run.project();
      const install = run.npm('install');
      if (part === 'placing') run.download.goOn();
      await run[part].there;
      const path = `${ROOT}/package.json`;
      const data = new TextEncoder().encode('{"name":"saved"}');
      const request = { kind: 'write', operationId: 'save', path, data } as const;
      const expectedVersion = run.owner.versionOf(path);
      const saving = Promise.resolve(
        project.handleFrame({
          type: 'rifty:owner-vfs-commit',
          request: { ...request, expectedVersion },
        }),
      );
      await waits(saving);
      const writes = ['a', 'b', 'c'].map((name) => {
        const own = `${ROOT}/node_modules/${name}`;
        return Promise.resolve(
          project.mutationGuard([{ kind: 'write', path: own }], () =>
            run.owner.writeFileSync(own, data),
          ),
        );
      });
      const all = Promise.all([saving, ...writes]);
      await waits(all);
      run.download.goOn();
      run.placing.goOn();
      await installed(install);
      await all;
      await project.publicationBarrier();
      expect(await run.manifest()).toEqual({ name: 'saved' });
      expect(await run.vfs.exists(`${ROOT}/node_modules/c`)).toBe(true);
      await project.close();
    },
  );

  it.each([0, 1, 2, 4, 8])(
    'without an install: a save of the page, then a write of a program %i microtasks later',
    async (later) => {
      const run = await app();
      const project = run.project();
      const data = new TextEncoder().encode('mine');
      const [saved, written] = [`${ROOT}/src/a.js`, `${ROOT}/src/b.js`];
      const request = { kind: 'write', operationId: 'save', path: saved, data } as const;
      const saving = project.handleFrame({
        type: 'rifty:owner-vfs-commit',
        request: { ...request, expectedVersion: null },
      });
      for (let turn = 0; turn < later; turn += 1) await null;
      await project.mutationGuard([{ kind: 'write', path: written }], () =>
        run.owner.writeFileSync(written, data),
      );
      await saving;
      await project.publicationBarrier();
      await project.close();
    },
  );

  it('a project closed in the turn of a save that waits: the save is done first', async () => {
    const run = await app();
    const project = run.project();
    const install = run.npm('install');
    await run.download.there;
    const path = `${ROOT}/package.json`;
    const data = new TextEncoder().encode('{"name":"saved"}');
    const seen: string[] = [];
    const request = { kind: 'write', operationId: 'save', path, data } as const;
    const saving = Promise.resolve(
      project.handleFrame({
        type: 'rifty:owner-vfs-commit',
        request: { ...request, expectedVersion: run.owner.versionOf(path) },
      }),
    ).then(() => seen.push('saved'));
    const closing = project.close().then(() => seen.push('closed'));
    await waits(Promise.race([saving, closing]));
    run.download.goOn();
    run.placing.goOn();
    await installed(install);
    await Promise.all([saving, closing]);
    expect(seen).toEqual(['saved', 'closed']);
    expect(await run.manifest()).toEqual({ name: 'saved' });
  });

  it('cancelled: what waited goes on, and the tree is not taken for whole', async () => {
    const run = await app();
    const cancel = new AbortController();
    const install = run.npm('install', { signal: cancel.signal });
    run.download.goOn();
    await run.placing.there;
    // As a closed tab leaves it.
    expect(await run.status()).toBe('pending');
    const waited = run.write(`${ROOT}/package.json`, MANIFEST);
    await waits(waited);
    cancel.abort(new Error('^C'));
    run.placing.goOn();
    expect((await install).exitCode).not.toBe(0);
    await waited;
    await run.packages.quiesce();
    expect(await run.status()).not.toBe('trusted');
  });

  it.each(['ends', 'fails', 'is stopped'])('its files are saved in one piece: %s', async (how) => {
    const run = await app();
    const cancel = new AbortController();
    const install = run.npm('install', { signal: cancel.signal });
    await run.download.there;
    expect(run.saving).toEqual([]);
    run.download.goOn();
    await run.placing.there;
    expect(run.saving).toEqual(['held']);
    if (how === 'is stopped') cancel.abort(new Error('^C'));
    if (how === 'fails') run.fsSync.rmSync(`${ROOT}/node_modules/ms`, { recursive: true });
    run.placing.goOn();
    const { exitCode } = await install;
    if (how === 'ends') expect(exitCode).toBe(0);
    else expect(exitCode).not.toBe(0);
    // A stopped command answers before its install has ended.
    await run.packages.quiesce();
    expect(run.saving).toEqual(['held', 'released']);
  });

  it.each(['whole', 'as it was, the install failed'])(
    'while the tree is saved (%s) files are written; what needs it marked waits',
    async (how) => {
      const run = await app();
      run.download.goOn();
      run.placing.goOn();
      if (how !== 'whole') {
        await installed(run.npm('install'));
        await run.packages.quiesce();
        // npm's record: only a tree with one is kept for known.
        run.fsSync.writeFileSync(`${ROOT}/node_modules/.package-lock.json`, new Uint8Array());
      }
      run.answer.asked = run.slowDisk;
      const install = run.npm(how === 'whole' ? 'install' : 'install nope');
      await run.saved.there;
      await run.write(`${ROOT}/src/a.js`, 'a');
      const manifest = run.write(`${ROOT}/package.json`, MANIFEST);
      const child = run.packages.reserveChildAdmission(ROOT);
      await waits(Promise.race([manifest, child]));
      run.saved.goOn();
      expect((await install).exitCode === 0).toBe(how === 'whole');
      await manifest;
      (await child).commit();
    },
  );

  it('a file written while the tree is saved leaves it trusted', async () => {
    const run = await app();
    run.placing.goOn();
    const install = run.npm('install');
    await run.download.there;
    run.slowDisk();
    run.download.goOn();
    await run.saved.there;
    await run.write(`${ROOT}/src/a.js`, 'a');
    run.saved.goOn();
    await installed(install);
    await run.packages.quiesce();
    expect(await run.status()).toBe('trusted');
  });

  it('npm ci: files are written all along, package.json and the lock wait for the tree', async () => {
    const run = await app();
    const lock = await run.locked();
    const install = run.npm('ci');
    await run.download.there;
    await run.write(`${ROOT}/src/a.js`, 'a');
    run.download.goOn();
    await run.placing.there;
    expect(run.saving).toEqual(['held']);
    await run.write(`${ROOT}/src/b.js`, 'b');
    const waited = run.write(`${ROOT}/package-lock.json`, `${lock}\n`);
    await waits(waited);
    run.placing.goOn();
    await installed(install);
    await waited;
    expect(run.saving).toEqual(['held', 'released']);
    expect(await run.vfs.exists(INDEX)).toBe(true);
    expect(await run.vfs.exists(`${ROOT}/node_modules/old`)).toBe(false);
    expect(await run.vfs.readFileText(`${ROOT}/package-lock.json`)).toBe(`${lock}\n`);
  });

  it('they are saved before the packages’ scripts run', async () => {
    const seen: string[] = [];
    const result = { packages: [] } as unknown as InstallResult;
    const during = async <T>(_plan: unknown, run: () => Promise<T>) => {
      seen.push('scripts');
      return run();
    };
    await installBesideOthers(
      async (options) => {
        options.beforeLink?.();
        await options.scripts?.during?.(undefined as never, async () => {});
        return result;
      },
      { vfs: createMemoryFs().vfs, cwd: ROOT, scripts: { during } as unknown as InstallScriptHost },
      {
        holdSaving: () => {
          seen.push('held');
          return () => void seen.push('released');
        },
      },
    );
    expect(seen.slice(0, 3)).toEqual(['held', 'released', 'scripts']);
  });
});
