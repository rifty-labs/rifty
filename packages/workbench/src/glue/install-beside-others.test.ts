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
import { createOwnerVfsAuthorityComposition } from '../workers/owner-vfs-authority.ts';
import { createWorkbenchProjectVfs } from '../workers/workbench-project-vfs.ts';
import { installArtifactIdentity } from './install-artifact-identity.ts';
import { installBesideOthers } from './install-beside-others.ts';
import { createInstallStampAuthority } from './install-stamp-authority.ts';
import { createTestNpmPackageAcquisitionAuthority } from './npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from './npm-shell-command.ts';
import { createPackageMutationExecutor } from './package-mutation-executor.ts';

const ROOT = '/project';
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
  const saved = stop();
  // As in the product: the installer writes through the owner, which numbers each change.
  const own = linkView(owner);
  vfs.writeFile = async (path, data) => {
    if (path === INDEX) await placing.pass();
    own.writeFileSync(path, text(data));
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
  const packages = createTestNpmPackageAcquisitionAuthority(deps, { stamps });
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
  return {
    ...{ vfs, fsSync, owner, stamps, packages, mutations, npm, write, answer, saving, project },
    download,
    placing,
    saved,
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
  it('files are written, the tree’s and package.json too, and processes start', async () => {
    const run = await app();
    const install = run.npm('install');
    await run.download.there;
    await run.write(`${ROOT}/src/a.js`, 'a');
    await run.write(`${ROOT}/package-lock.json`, '{}');
    await run.write(`${ROOT}/package.json`, { ...MANIFEST, type: 'module' });
    const child = run.packages.reserveChildAdmission(ROOT);
    (await child).commit();
    run.download.goOn();
    run.placing.goOn();
    await installed(install);
    expect(await run.vfs.readFileText(`${ROOT}/src/a.js`)).toBe('a');
  });

  it('files are written one at a time, and the tree only after what has begun', async () => {
    const run = await app();
    const install = run.npm('install');
    await run.download.there;
    const slow = stop();
    const seen: string[] = [];
    const write = (path: string, work: () => Promise<void>) =>
      run.mutations.guardedMutation([{ kind: 'write', path: `${ROOT}/${path}` }], async () => {
        seen.push(path);
        await work();
        seen.push(`${path} is there`);
      });
    const first = write('a', slow.pass);
    await slow.there;
    const second = write('b', async () => {});
    run.download.goOn();
    void run.placing.there.then(() => seen.push('tree'));
    await waits(Promise.race([second, run.placing.there]));
    slow.goOn();
    await first;
    run.placing.goOn();
    await installed(install);
    await second;
    expect(seen.slice(0, 2)).toEqual(['a', 'a is there']);
    expect(seen.indexOf('tree')).toBeGreaterThan(1);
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

  it('a tree removed and begun anew is not taken for whole', async () => {
    const run = await app();
    run.fsSync.mkdirSync(`${ROOT}/node_modules/mine`, { recursive: true });
    const install = run.npm('install');
    await run.download.there;
    const path = `${ROOT}/node_modules`;
    await run.mutations.guardedMutation([{ kind: 'rm', path }], async () =>
      run.owner.rmSync(path, { recursive: true }),
    );
    await run.write(`${ROOT}/src/a.js`, '');
    run.owner.mkdirSync(path, {});
    run.download.goOn();
    run.placing.goOn();
    await install;
    await run.packages.quiesce();
    // Whatever it says, a later open must not trust a mark revoked meanwhile.
    expect(await run.status()).not.toBe('trusted');
  });

  it.each([
    ['install', { ms: '2.0.0' }],
    ['install ms@2.0.0', { ms: '^2.0.0' }],
  ])('npm %s keeps what was written to package.json meanwhile', async (line, dependencies) => {
    const { dependencies: _none, ...bare } = MANIFEST;
    const run = await app(line === 'install' ? MANIFEST : bare);
    const install = run.npm(line);
    await run.download.there;
    await run.write(`${ROOT}/package.json`, { ...(await run.manifest()), type: 'module' });
    run.download.goOn();
    run.placing.goOn();
    await installed(install);
    expect(await run.manifest()).toMatchObject({ type: 'module', dependencies });
    await run.packages.quiesce();
    // The tree was made of the text before.
    expect(await run.status()).not.toBe('trusted');
  });

  it.each([
    ['node_modules removed', [{ kind: 'rm', path: `${ROOT}/node_modules` }], 'node_modules'],
    ['the project renamed', [{ kind: 'rename', sourcePath: ROOT, targetPath: '/moved' }], ''],
  ] as const)('%s: code 1, the reason, no half-made tree', async (_name, intents, gone) => {
    const run = await app();
    run.fsSync.mkdirSync(`${ROOT}/node_modules/mine`, { recursive: true });
    const install = run.npm('install');
    await run.download.there;
    await run.mutations.guardedMutation(intents, async () => {
      const [intent] = intents;
      if (intent.kind === 'rm') run.owner.rmSync(intent.path, { recursive: true });
      else run.owner.renameSync(intent.sourcePath, intent.targetPath);
    });
    run.download.goOn();
    run.placing.goOn();
    const result = await install;
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      `ENOENT: ${ROOT}${gone && `/${gone}`} was moved or removed during the install`,
    );
    expect(await run.vfs.exists(`${ROOT}/node_modules`)).toBe(false);
    await run.packages.quiesce();
    expect(await run.status()).not.toBe('trusted');
  });

  it.each(['install', 'install ms@2.0.0'])(
    'npm %s: another project begun at its place is left alone',
    async (line) => {
      const run = await app();
      const install = run.npm(line);
      await run.download.there;
      await run.mutations.guardedMutation(
        [{ kind: 'rename', sourcePath: ROOT, targetPath: '/old' }],
        async () => run.owner.renameSync(ROOT, '/old'),
      );
      await run.mutations.guardedMutation([{ kind: 'mkdir', path: ROOT }], async () =>
        run.owner.mkdirSync(ROOT, {}),
      );
      await run.write(`${ROOT}/package.json`, { name: 'new' });
      await run.write(`${ROOT}/package-lock.json`, 'mine');
      run.download.goOn();
      run.placing.goOn();
      const result = await install;
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`ENOENT: ${ROOT} was moved or removed during the install`);
      await run.packages.quiesce();
      expect(await run.manifest()).toEqual({ name: 'new' });
      expect(await run.vfs.readFileText(`${ROOT}/package-lock.json`)).toBe('mine');
      expect(await run.vfs.exists(`${ROOT}/node_modules`)).toBe(false);
    },
  );

  it.each(['cancelled', 'refused by the registry'])(
    '%s: the tree is as it was, and what waited goes on',
    async (how) => {
      const run = await app();
      const cancel = new AbortController();
      const install = run.npm('install', { signal: cancel.signal });
      await run.download.there;
      const waited = run.mutations.reset({ root: ROOT }, async () => ({ status: 'noop' }));
      if (how === 'cancelled') cancel.abort(new Error('^C'));
      else run.answer.tarball = () => new Response('no', { status: 404 });
      run.download.goOn();
      expect((await install).exitCode).not.toBe(0);
      await waited;
      expect(await run.vfs.exists(`${ROOT}/node_modules/ms`)).toBe(false);
      await run.write(`${ROOT}/package.json`, MANIFEST);
    },
  );
});

describe('beside an install, while it writes its tree', () => {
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
  it.each<[boolean, string, VfsMutationIntent]>([
    [true, 'a file of the project', one('write', 'src/a.js')],
    [true, 'the manifest of a workspace package', one('write', 'packages/a/package.json')],
    [true, 'the tree of a workspace package', one('write', 'packages/a/node_modules/x/i.js')],
    [true, 'the tree of another project', one('write', '/other/node_modules/x.js')],
    [true, 'a name that starts as the tree’s', one('write', 'node_modules2')],
    [true, 'the link to the tree itself, removed', one('rm', 'deps')],
    [true, 'a rename outside', two('rename', 'src/a.js', 'src/b.js')],
    [false, 'package.json', one('write', 'package.json')],
    [false, 'the lock', one('write', 'package-lock.json')],
    [false, 'a file of the tree', one('write', 'node_modules/ms/readme.md')],
    [false, 'the tree removed', one('rm', 'node_modules')],
    [false, 'the project removed', one('rm', '')],
    [false, 'the project renamed', two('rename', '', '/moved')],
    [false, 'a rename into the tree', two('rename', 'src/a.js', 'node_modules/a.js')],
    [false, 'a rename out of the tree', two('rename', 'node_modules/mine', 'mine')],
    [false, 'a copy of the tree', two('copy', 'node_modules', '/copy')],
    [false, 'the tree through a link', one('write', 'deps/x.js')],
    [false, 'the tree through `..`', one('write', 'deps/mine/../x.js')],
    [false, 'package.json through a link', one('write', 'manifest')],
    [false, 'a package not there yet, through a link', one('write', 'soon/x.js')],
    [false, 'the file the lock is a link to', one('write', '/shared/lock.json')],
  ])('passes=%s: %s', async (passing, _name, intent) => {
    const run = await app();
    const { fsSync } = run;
    fsSync.mkdirSync(`${ROOT}/node_modules/mine`, { recursive: true });
    fsSync.mkdirSync('/shared', {});
    fsSync.writeFileSync('/shared/lock.json', new Uint8Array());
    for (const [link, target] of [
      ['deps', 'node_modules'],
      ['manifest', 'package.json'],
      ['soon', 'node_modules/ms/lib'],
    ] as const)
      fsSync.symlinkSync(target, `${ROOT}/${link}`);
    const install = run.npm('install');
    await run.download.there;
    run.fsSync.symlinkSync('/shared/lock.json', `${ROOT}/package-lock.json`);
    run.download.goOn();
    await run.placing.there;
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
    run.placing.goOn();
    await installed(install);
    await asked;
  });

  it('the lock is a link the owner cannot follow: what may be its file waits', async () => {
    const run = await app();
    const install = run.npm('install');
    await run.download.there;
    // As a program sees its own files: the owner has no such path.
    run.fsSync.symlinkSync('/home/project/src/lock.json', `${ROOT}/package-lock.json`);
    run.download.goOn();
    await run.placing.there;
    const asked = run.write(`${ROOT}/src/lock.json`, 'mine');
    await waits(asked);
    run.placing.goOn();
    await install;
    await asked;
    expect(await run.vfs.readFileText(`${ROOT}/src/lock.json`)).toBe('mine');
  });

  it.each(['a program', 'the page'])(
    'what %s writes to the tree waits alone: other writes and reads go on',
    async (whose) => {
      const run = await app();
      const project = run.project();
      const install = run.npm('install');
      run.download.goOn();
      await run.placing.there;
      const path = `${ROOT}/package.json`;
      const data = new TextEncoder().encode(JSON.stringify({ ...MANIFEST, type: 'module' }));
      const waited =
        whose === 'a program'
          ? Promise.resolve(
              project.mutationGuard([{ kind: 'write', path }], () =>
                run.owner.writeFileSync(path, data),
              ),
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
      expect(await project.readConsistent(() => run.owner.existsSync(own))).toBe(true);
      await waits(waited);
      run.placing.goOn();
      await installed(install);
      await waited;
      expect(await run.manifest()).toMatchObject({ type: 'module' });
      await project.close();
    },
  );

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
    const made = await app();
    made.download.goOn();
    made.placing.goOn();
    await installed(made.npm('install'));
    const lock = await made.vfs.readFileText(`${ROOT}/package-lock.json`);
    const run = await app();
    run.fsSync.writeFileSync(`${ROOT}/package-lock.json`, new TextEncoder().encode(lock));
    run.fsSync.mkdirSync(`${ROOT}/node_modules/old`, { recursive: true });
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
        await options.beforePlacing?.();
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
