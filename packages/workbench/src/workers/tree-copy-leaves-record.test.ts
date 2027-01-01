/**
 * A copy of a tree leaves out the install record where its place is guarded (ADR-0261): the guest's
 * `fs.cp*` (guest `node:fs` → sync-RPC → the owner's handlers) and the shell's `cp`, COI (the package
 * FIFO over `OwnerVfsAuthority`) and no-COI (`InstallClaimFs`). The program's own call at the record
 * stays EPERM; a plain file copied onto a record's place stays a copy error; another entry's error in
 * the same walk is the one it gives without a record.
 */
import { loadBuiltin } from '@riftydev/io';
import { SyncRpcFsSync, installRuntimeJsFsHandlers } from '@riftydev/runtime-js';
import { Shell } from '@riftydev/shell';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { createMemoryFs, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { installArtifactIdentity } from '../glue/install-artifact-identity.ts';
import {
  type InstallStampAuthority,
  createInstallStampAuthority,
} from '../glue/install-stamp-authority.ts';
import { installStampPath } from '../glue/install-stamp.ts';
import { createPackageMutationExecutor } from '../glue/package-mutation-executor.ts';
import { createGuestLayout } from './guest-layout.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { createPackageAcquisitionAuthority } from './package-acquisition-authority.ts';
import {
  ProjectTerminalFsSync,
  createProjectTerminalNamespace,
} from './project-terminal-namespace.ts';

afterEach(() => resetSyncMirror());

const ROOT = '/workspace';
const P = '/home/project';
const RECORD = installStampPath(ROOT);
const PACKAGE_JSON = '{"name":"app","dependencies":{"pkg":"1.0.0"}}\n';
const enc = new TextEncoder();
const project = { projectId: ROOT, root: ROOT, slug: ROOT, identity: installArtifactIdentity };
type Host = 'coi' | 'no-coi';

interface Guest {
  readonly fs: {
    cpSync(src: string, dst: string, options?: object): void;
    promises: { cp(src: string, dst: string, options?: object): Promise<void> };
    copyFileSync(src: string, dst: string): void;
  };
  readonly owner: FsSync;
  readonly stamps: InstallStampAuthority;
  readonly guard?: VfsMutationGuard;
}

/** An installed project (`pkg`, `.bin`, the record trusted) at `ROOT`, seen by a guest at `P`. */
async function guest(host: Host): Promise<Guest> {
  const { vfs, fsSync } = createMemoryFs();
  let owner: FsSync;
  let stamps: InstallStampAuthority;
  let guard: VfsMutationGuard | undefined;
  if (host === 'coi') {
    const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(fsSync, {
      ownerEpoch: 'owner',
      initialRoots: ['/'],
    });
    owner = authority;
    stamps = createInstallStampAuthority({ vfs, fsSync: authority, claimIo: installStampClaims });
    const packages = createPackageAcquisitionAuthority({
      stamps,
      adapter: {
        planSnapshotRestore: async () => ({ status: 'rejected', reason: 'unused' }),
        install: async () => {
          throw new Error('unused install');
        },
        reset: async () => {},
        switchProject: async () => {},
      },
    });
    const mutations = createPackageMutationExecutor({
      packages,
      fs: authority,
      assertPortablePaths: (paths) => authority.assertPortablePaths(paths),
      activeProject: () => project,
    });
    guard = (batch, run) => mutations.guardedMutationNow(batch, run);
  } else {
    const { fs, claims } = createInstallClaimFs(fsSync);
    owner = fs;
    stamps = createInstallStampAuthority({
      runtimeTier: 'no-coi',
      vfs,
      fsSync: fs,
      claimIo: claims,
    });
  }
  for (const dir of ['node_modules/pkg', 'node_modules/.bin', 'src'])
    owner.mkdirSync(`${ROOT}/${dir}`, { recursive: true });
  owner.writeFileSync(`${ROOT}/package.json`, enc.encode(PACKAGE_JSON));
  owner.writeFileSync(`${ROOT}/node_modules/pkg/index.js`, enc.encode('code'));
  owner.writeFileSync(`${ROOT}/src/main.js`, enc.encode('main'));
  const claim = await stamps.demote(project);
  const promoted = await stamps.promote(
    { ...project, packageJsonText: PACKAGE_JSON },
    { epoch: claim.epoch, packages: 1 },
  );
  if (promoted.status !== 'trusted') throw new Error(`setup: ${JSON.stringify(promoted)}`);
  owner.mkdirSync('/guest/tmp', { recursive: true });
  const handlers = new Map<
    string,
    { handler: (p: unknown) => unknown; decode?: (p: Uint8Array) => unknown }
  >();
  installRuntimeJsFsHandlers(
    {
      register: (
        method: string,
        handler: (p: unknown) => unknown,
        options?: { decodeBinaryRequest?: (p: Uint8Array) => unknown },
      ) => handlers.set(method, { handler, decode: options?.decodeBinaryRequest }),
    } as never,
    () => owner,
    guard,
  );
  const call = (binary: boolean) => (method: string, payload: unknown) => {
    const entry = handlers.get(method);
    if (!entry) throw new Error(`missing handler: ${method}`);
    const request = binary && entry.decode ? entry.decode(payload as Uint8Array) : payload;
    const reply = entry.handler(request);
    if (reply instanceof Promise) throw new Error(`${method} waited in a unit row`);
    return reply;
  };
  setSyncMirror(
    new ProjectTerminalFsSync(
      new SyncRpcFsSync(call(false), call(true)),
      createGuestLayout(P, ROOT),
    ),
  );
  return { fs: loadBuiltin('fs') as unknown as Guest['fs'], owner, stamps, guard };
}

const codeOf = async (run: () => unknown) => {
  try {
    await run();
    return 'ok';
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    return e.code === undefined ? String(e) : `${e.code} ${e.syscall ?? ''}`.trim();
  }
};
/** Names under `dir` (directories with a `/`), sorted. */
function names(fs: FsSync, dir: string, prefix = ''): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .flatMap(({ name }) => {
      const at = `${dir}/${name}`;
      return fs.lstatSync(at).isDirectory
        ? [`${prefix}${name}/`, ...names(fs, at, `${prefix}${name}/`)]
        : [`${prefix}${name}`];
    })
    .sort();
}
const trusted = (stamps: InstallStampAuthority) =>
  stamps.check({ root: ROOT, slug: ROOT }).then(({ status }) => status);

const TREE_WAYS = [
  ['fs.cpSync', (fs: Guest['fs'], s: string, d: string) => fs.cpSync(s, d, { recursive: true })],
  [
    'fs.cpSync filter',
    (fs: Guest['fs'], s: string, d: string) =>
      fs.cpSync(s, d, { recursive: true, filter: () => true }),
  ],
  [
    'fs.promises.cp',
    (fs: Guest['fs'], s: string, d: string) => fs.promises.cp(s, d, { recursive: true }),
  ],
] as const;

for (const host of ['coi', 'no-coi'] as const) {
  describe(`${host}: a guest's copy of a tree leaves the record out`, () => {
    it.each(TREE_WAYS)(
      '%s of node_modules into another node_modules: every entry but the record',
      async (_way, copy) => {
        const { fs, owner, stamps } = await guest(host);
        owner.mkdirSync(`${ROOT}/x`, {});
        expect(await codeOf(() => copy(fs, `${P}/node_modules`, `${P}/x/node_modules`))).toBe('ok');
        expect(names(owner, `${ROOT}/x/node_modules`)).toEqual(
          names(owner, `${ROOT}/node_modules`).filter((n) => n !== '.rifty-install-stamp.json'),
        );
        await expect(trusted(stamps)).resolves.toBe('trusted');
      },
    );

    it.each(TREE_WAYS)(
      '%s of the project to /tmp: every entry but the record',
      async (_way, copy) => {
        const { fs, owner, stamps } = await guest(host);
        expect(await codeOf(() => copy(fs, P, '/tmp/p'))).toBe('ok');
        expect(names(owner, '/guest/tmp/p')).toEqual(
          names(owner, ROOT).filter((n) => n !== 'node_modules/.rifty-install-stamp.json'),
        );
        await expect(trusted(stamps)).resolves.toBe('trusted');
      },
    );

    // The program's own call at the record: as before.
    it.each([
      [
        'fs.cpSync of the record',
        (fs: Guest['fs'], d: string) => fs.cpSync(`${P}/node_modules/.rifty-install-stamp.json`, d),
      ],
      [
        'copyFileSync of the record',
        (fs: Guest['fs'], d: string) =>
          fs.copyFileSync(`${P}/node_modules/.rifty-install-stamp.json`, d),
      ],
    ] as const)('%s onto a record place stays EPERM', async (_name, copy) => {
      const { fs, owner } = await guest(host);
      owner.mkdirSync(`${ROOT}/x/node_modules`, { recursive: true });
      expect(await codeOf(() => copy(fs, `${P}/x/node_modules/.rifty-install-stamp.json`))).toMatch(
        /^EPERM/,
      );
      expect(owner.existsSync(`${ROOT}/x/node_modules/.rifty-install-stamp.json`)).toBe(false);
    });

    // A plain file (not at a record's place) copied onto one: the copy's error, not a left-out record.
    it.each(TREE_WAYS)(
      '%s of a directory holding a plain copy into a node_modules: EPERM, the walk stops',
      async (_way, copy) => {
        const { fs, owner } = await guest(host);
        owner.mkdirSync(`${ROOT}/d`, {});
        owner.writeFileSync(`${ROOT}/d/.rifty-install-stamp.json`, owner.readFileBytesSync(RECORD));
        owner.writeFileSync(`${ROOT}/d/zz.txt`, enc.encode('z'));
        owner.mkdirSync(`${ROOT}/x`, {});
        expect(await codeOf(() => copy(fs, `${P}/d`, `${P}/x/node_modules`))).toBe(
          'EPERM copyfile',
        );
        expect(names(owner, `${ROOT}/x/node_modules`)).toEqual([]);
      },
    );

    // Another entry's error in the same walk is the one the same walk gives without a record.
    it.each(TREE_WAYS)(
      '%s whose other entry cannot be copied fails as without the record',
      async (_way, copy) => {
        const { fs, owner } = await guest(host);
        for (const at of ['plain/.bin', 'plain/pkg', 'y/node_modules', 'x/node_modules'])
          owner.mkdirSync(`${ROOT}/${at}`, { recursive: true });
        owner.writeFileSync(`${ROOT}/plain/pkg/index.js`, enc.encode('code'));
        for (const at of ['y', 'x'])
          owner.writeFileSync(`${ROOT}/${at}/node_modules/pkg`, enc.encode('a file'));
        const without = await codeOf(() => copy(fs, `${P}/plain`, `${P}/y/node_modules`));
        expect(without).not.toBe('ok');
        expect(await codeOf(() => copy(fs, `${P}/node_modules`, `${P}/x/node_modules`))).toBe(
          without,
        );
        expect(owner.existsSync(`${ROOT}/x/node_modules/.rifty-install-stamp.json`)).toBe(false);
      },
    );
  });

  describe(`${host}: the shell's cp of a tree leaves the record out`, () => {
    /** `line` typed in the project, over the guest's namespace (COI: the package FIFO). */
    async function typed(line: string, prep?: (owner: FsSync) => void) {
      const { owner, stamps, guard } = await guest(host);
      prep?.(owner);
      const namespace = createProjectTerminalNamespace({
        layout: createGuestLayout(P, ROOT),
        fileSystem: owner,
        ...(guard ? { mutationGuard: guard } : {}),
      });
      const shell = new Shell({
        cwd: P,
        fileSystem: namespace.fileSystem,
        ...(namespace.mutationGuard ? { mutationGuard: namespace.mutationGuard } : {}),
      });
      const { exitCode, stderr } = await shell.run(line);
      return { exitCode, stderr, owner, stamps };
    }
    const mkX = (owner: FsSync) => owner.mkdirSync(`${ROOT}/x`, {});

    it('cp -r node_modules x/node_modules: exit 0, every entry but the record', async () => {
      const { exitCode, stderr, owner, stamps } = await typed(
        'cp -r node_modules x/node_modules',
        mkX,
      );
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
      expect(names(owner, `${ROOT}/x/node_modules`)).toEqual(['.bin/', 'pkg/', 'pkg/index.js']);
      await expect(trusted(stamps)).resolves.toBe('trusted');
    });

    // The form that copies what a directory holds into one that is there: with COI its children
    // are one batch of the package guard; the record is no part of it, the rest is.
    it('cp -r node_modules/. x/node_modules: exit 0, every entry but the record', async () => {
      const { exitCode, stderr, owner } = await typed('cp -r node_modules/. x/node_modules', (o) =>
        o.mkdirSync(`${ROOT}/x/node_modules`, { recursive: true }),
      );
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
      expect(names(owner, `${ROOT}/x/node_modules`)).toEqual(['.bin/', 'pkg/', 'pkg/index.js']);
    });

    it('cp -r d/. x/node_modules of a plain copy at the record place: refused as before, nothing copied', async () => {
      const { exitCode, owner } = await typed('cp -r d/. x/node_modules', (o) => {
        o.mkdirSync(`${ROOT}/d`, {});
        o.writeFileSync(`${ROOT}/d/.rifty-install-stamp.json`, o.readFileBytesSync(RECORD));
        o.writeFileSync(`${ROOT}/d/aa.txt`, enc.encode('a'));
        o.mkdirSync(`${ROOT}/x/node_modules`, { recursive: true });
      });
      expect(exitCode).toBe(1);
      // COI refuses the batch whole; no-COI's walk copies what comes before the refusal (name order).
      expect(names(owner, `${ROOT}/x/node_modules`)).toEqual(host === 'coi' ? [] : ['aa.txt']);
    });

    it('cp -r d x/node_modules of a plain copy at the record place: exit 1, the copy not there', async () => {
      const { exitCode, stderr, owner } = await typed('cp -r d x/node_modules', (o) => {
        o.mkdirSync(`${ROOT}/d`, {});
        o.writeFileSync(`${ROOT}/d/.rifty-install-stamp.json`, o.readFileBytesSync(RECORD));
        o.mkdirSync(`${ROOT}/x`, {});
      });
      expect(exitCode).toBe(1);
      expect(stderr).toMatch(/EPERM|Permission denied/);
      expect(owner.existsSync(`${ROOT}/x/node_modules/.rifty-install-stamp.json`)).toBe(false);
    });

    it('cp of the record onto a record place: exit 1, as before', async () => {
      const { exitCode, stderr, owner } = await typed(
        'cp node_modules/.rifty-install-stamp.json x/node_modules/.rifty-install-stamp.json',
        (o) => o.mkdirSync(`${ROOT}/x/node_modules`, { recursive: true }),
      );
      expect(exitCode).toBe(1);
      expect(stderr).toMatch(/EPERM|Permission denied/);
      expect(owner.existsSync(`${ROOT}/x/node_modules/.rifty-install-stamp.json`)).toBe(false);
    });

    it('cp -r whose other entry cannot be copied: exit 1, that entry named, not the record', async () => {
      const { exitCode, stderr } = await typed('cp -r node_modules/. x/node_modules', (o) => {
        o.mkdirSync(`${ROOT}/x/node_modules`, { recursive: true });
        o.writeFileSync(`${ROOT}/x/node_modules/pkg`, enc.encode('a file'));
      });
      expect(exitCode).toBe(1);
      expect(stderr).toMatch(/pkg/);
      expect(stderr).not.toMatch(/rifty-install-stamp|EPERM|Permission denied/);
    });
  });
}
