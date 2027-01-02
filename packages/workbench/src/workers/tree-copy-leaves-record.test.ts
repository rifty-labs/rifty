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
import type { FsSync, VfsErrorCode, VfsMutationGuard } from '@riftydev/vfs';
import {
  LinkResolvingFsSync,
  MemoryFsSync,
  VfsError,
  createMemoryFs,
  resetSyncMirror,
  setSyncMirror,
  syncMirror,
} from '@riftydev/vfs/internal';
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
import { ownerLinkRealm } from './owner-link-realm.ts';
import { followingOwnerAuthority } from './owner-vfs-authority-view.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { createPackageAcquisitionAuthority } from './package-acquisition-authority.ts';
import {
  ProjectTerminalFsSync,
  createProjectTerminalNamespace,
} from './project-terminal-namespace.ts';

afterEach(() => resetSyncMirror());

// Below a directory, as the owner keeps projects: the guest's other mounts are beside it.
const ROOT = '/owner/workspace';
const P = '/home/project';
const GUEST_TMP = '/owner/guest/tmp';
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
      // Through the user's links, as the owner's (`workbench-owner-runtime.ts`).
      fs: followingOwnerAuthority(
        authority,
        new LinkResolvingFsSync(authority, {
          realm: ownerLinkRealm(() => createGuestLayout(P, ROOT)),
        }),
      ),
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
  owner.mkdirSync(GUEST_TMP, { recursive: true });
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
        expect(names(owner, `${GUEST_TMP}/p`)).toEqual(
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

    // ADR-0307: writes inside an installed tree leave it installed, another tree's packages too.
    it('fs.promises.cp of another node_modules over the installed one: its record untouched, trusted', async () => {
      const { fs, owner, stamps } = await guest(host);
      const before = owner.readFileBytesSync(RECORD);
      owner.mkdirSync(`${ROOT}/a/node_modules/pkg`, { recursive: true });
      owner.writeFileSync(`${ROOT}/a/node_modules/pkg/index.js`, enc.encode('other'));
      await fs.promises.cp(`${P}/a/node_modules`, `${P}/node_modules`, { recursive: true });
      expect(
        new TextDecoder().decode(owner.readFileBytesSync(`${ROOT}/node_modules/pkg/index.js`)),
      ).toBe('other');
      expect(owner.readFileBytesSync(RECORD)).toEqual(before);
      await expect(trusted(stamps)).resolves.toBe('trusted');
    });

    // A place named `node_modules` is a record's by its name, a link there too: all else is copied.
    it.each(TREE_WAYS)(
      '%s into a link named node_modules: every entry but the record',
      async (_way, copy) => {
        const { fs, owner } = await guest(host);
        for (const at of ['store', 'a']) owner.mkdirSync(`${ROOT}/${at}`, {});
        owner.symlinkSync(`${P}/store`, `${ROOT}/a/node_modules`);
        expect(await codeOf(() => copy(fs, `${P}/node_modules/.`, `${P}/a/node_modules/.`))).toBe(
          'ok',
        );
        expect(names(owner, `${ROOT}/store`)).toEqual(['.bin/', 'pkg/', 'pkg/index.js']);
      },
    );

    // Where the copy goes and what it reads are places on disk, whatever links name them.
    it.each([
      ['through a link', 'nm', 'x/node_modules', { dereference: true }],
      ['through a link and a dot', 'nm/.', 'x/node_modules', {}],
      ['up from a package', 'node_modules/pkg/..', 'x/node_modules', {}],
      ['into a link', 'node_modules', 'to-x/', {}],
    ] as const)('node_modules %s: every entry but the record', async (_name, from, to, options) => {
      for (const cp of ['cpSync', 'promises.cp'] as const) {
        const { fs, owner } = await guest(host);
        owner.mkdirSync(`${ROOT}/x/node_modules`, { recursive: true });
        owner.symlinkSync(`${P}/node_modules`, `${ROOT}/nm`);
        owner.symlinkSync(`${P}/x/node_modules`, `${ROOT}/to-x`);
        const all = { recursive: true, ...options };
        const copy = () =>
          cp === 'cpSync'
            ? fs.cpSync(`${P}/${from}`, `${P}/${to}`, all)
            : fs.promises.cp(`${P}/${from}`, `${P}/${to}`, {
                ...all,
                dereference: 'dereference' in options || to === 'to-x/',
              });
        expect([cp, await codeOf(copy)]).toEqual([cp, 'ok']);
        expect(names(owner, `${ROOT}/x/node_modules`)).toEqual(['.bin/', 'pkg/', 'pkg/index.js']);
      }
    });

    it.each([
      ['a link named node_modules', 'a/node_modules', { dereference: true }],
      ['up from a link in node_modules', 'node_modules/sub/..', {}],
    ] as const)('a plain copy reached by %s is no record: EPERM', async (_name, from, options) => {
      const { fs, owner } = await guest(host);
      for (const at of ['plain/dir', 'a', 'x'])
        owner.mkdirSync(`${ROOT}/${at}`, { recursive: true });
      owner.writeFileSync(
        `${ROOT}/plain/.rifty-install-stamp.json`,
        owner.readFileBytesSync(RECORD),
      );
      owner.symlinkSync(`${P}/plain`, `${ROOT}/a/node_modules`);
      owner.symlinkSync(`${P}/plain/dir`, `${ROOT}/node_modules/sub`);
      const copy = () =>
        fs.cpSync(`${P}/${from}`, `${P}/x/node_modules`, { recursive: true, ...options });
      expect(await codeOf(copy)).toBe('EPERM copyfile');
    });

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
    async function typed(
      line: string,
      prep?: (owner: FsSync, stamps: InstallStampAuthority) => void | Promise<void>,
    ) {
      const { owner, stamps, guard } = await guest(host);
      await prep?.(owner, stamps);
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

    // The batch and the walk leave out the same child: by where it is on disk.
    it.each([
      ['a link', 'nm/.'],
      ['up from a package', 'node_modules/pkg/..'],
      ['up from a package, dotted', 'node_modules/pkg/../.'],
    ])('cp -r of node_modules by %s: exit 0, every entry but the record', async (_name, from) => {
      const { exitCode, stderr, owner } = await typed(`cp -r ${from} x/node_modules`, (o) => {
        o.mkdirSync(`${ROOT}/x/node_modules`, { recursive: true });
        o.symlinkSync(`${P}/node_modules`, `${ROOT}/nm`);
      });
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
      expect(names(owner, `${ROOT}/x/node_modules`)).toEqual(['.bin/', 'pkg/', 'pkg/index.js']);
    });

    it('cp -r node_modules/. whose record goes while it waits for its turn: exit 0, the rest copied', async () => {
      const { owner, guard } = await guest(host);
      owner.mkdirSync(`${ROOT}/x/node_modules`, { recursive: true });
      const waits: VfsMutationGuard = async (batch, run) => {
        const rm = () => owner.rmSync(RECORD, { force: true });
        await (guard ? guard([{ kind: 'rm', path: RECORD }], rm) : rm());
        return guard ? await guard(batch, run) : await run();
      };
      const namespace = createProjectTerminalNamespace({
        layout: createGuestLayout(P, ROOT),
        fileSystem: owner,
        mutationGuard: waits,
      });
      const shell = new Shell({
        cwd: P,
        fileSystem: namespace.fileSystem,
        ...(namespace.mutationGuard ? { mutationGuard: namespace.mutationGuard } : {}),
      });
      const { exitCode, stderr } = await shell.run('cp -r node_modules/. x/node_modules');
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
      expect(names(owner, `${ROOT}/x/node_modules`)).toEqual(['.bin/', 'pkg/', 'pkg/index.js']);
    });

    // cp takes the directory the link names (`fs.cp*` above judge the link's name too): no record's place.
    it('cp -r node_modules/. into a link named node_modules: every entry, the record an ordinary file', async () => {
      const { exitCode, stderr, owner } = await typed(
        'cp -r node_modules/. a/node_modules',
        (o) => {
          for (const at of ['store', 'a']) o.mkdirSync(`${ROOT}/${at}`, {});
          o.symlinkSync(`${P}/store`, `${ROOT}/a/node_modules`);
        },
      );
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
      expect(names(owner, `${ROOT}/store`)).toEqual(names(owner, `${ROOT}/node_modules`));
      expect(owner.readFileBytesSync(`${ROOT}/store/.rifty-install-stamp.json`)).toEqual(
        owner.readFileBytesSync(RECORD),
      );
    });

    it('cp -r nm/. whose link moves to a plain copy while it waits: that copy is refused, not left out', async () => {
      const { owner, guard } = await guest(host);
      for (const at of ['x/node_modules', 'plain/.bin', 'plain/pkg'])
        owner.mkdirSync(`${ROOT}/${at}`, { recursive: true });
      owner.writeFileSync(
        `${ROOT}/plain/.rifty-install-stamp.json`,
        owner.readFileBytesSync(RECORD),
      );
      owner.symlinkSync(`${P}/node_modules`, `${ROOT}/nm`);
      const waits: VfsMutationGuard = async (batch, run) => {
        owner.rmSync(`${ROOT}/nm`, {});
        owner.symlinkSync(`${P}/plain`, `${ROOT}/nm`);
        return guard ? await guard(batch, run) : await run();
      };
      const namespace = createProjectTerminalNamespace({
        layout: createGuestLayout(P, ROOT),
        fileSystem: owner,
        mutationGuard: waits,
      });
      const shell = new Shell({
        cwd: P,
        fileSystem: namespace.fileSystem,
        ...(namespace.mutationGuard ? { mutationGuard: namespace.mutationGuard } : {}),
      });
      const { exitCode, stderr } = await shell.run('cp -r nm/. x/node_modules');
      expect(exitCode).toBe(1);
      expect(stderr).toMatch(/EPERM|Permission denied/);
      expect(owner.existsSync(`${ROOT}/x/node_modules/.rifty-install-stamp.json`)).toBe(false);
    });

    // Known difference from before this rule (main ed02364895): with COI this batch (the terminal's, execSync's)
    // was refused whole, exit 1, nothing copied, the record kept. With COI `-p` ends the install: it sets the
    // time of `node_modules` itself, a change of the tree.
    it.each([
      ['-r', 'trusted'],
      ['-rp', host === 'coi' ? 'absent' : 'trusted'],
    ])(
      'cp %s of another installed node_modules/. over the installed one: copied, then %s',
      async (flags, left) => {
        const { exitCode, stderr, owner, stamps } = await typed(
          `cp ${flags} a/node_modules/. node_modules`,
          async (o, records) => {
            const other = { projectId: `${ROOT}/a`, root: `${ROOT}/a`, slug: `${ROOT}/a` };
            o.mkdirSync(`${ROOT}/a/node_modules/pkg`, { recursive: true });
            o.writeFileSync(`${ROOT}/a/node_modules/pkg/index.js`, enc.encode('other'));
            const identity = { ...other, identity: installArtifactIdentity };
            const { epoch } = await records.demote(identity);
            await records.promote(
              { ...identity, packageJsonText: PACKAGE_JSON },
              { epoch, packages: 1 },
            );
            expect(o.existsSync(`${ROOT}/a/node_modules/.rifty-install-stamp.json`)).toBe(true);
          },
        );
        expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
        expect(owner.readFileBytesSync(`${ROOT}/node_modules/pkg/index.js`)).toEqual(
          enc.encode('other'),
        );
        expect(await trusted(stamps)).toBe(left);
      },
    );

    it('cp -r of another node_modules in the place of the installed one: COI ends the install, as before', async () => {
      const { exitCode, owner, stamps } = await typed('cp -r a/node_modules .', (o) => {
        o.mkdirSync(`${ROOT}/a/node_modules/pkg`, { recursive: true });
        o.writeFileSync(`${ROOT}/a/node_modules/pkg/index.js`, enc.encode('other'));
      });
      expect(exitCode).toBe(0);
      expect(owner.existsSync(RECORD)).toBe(host === 'no-coi');
      expect(await trusted(stamps)).toBe(host === 'coi' ? 'absent' : 'trusted');
    });

    it('cp -r of a plain copy by a link named node_modules: refused as the directory itself', async () => {
      const { exitCode, owner } = await typed('cp -r a/node_modules/. x/node_modules', (o) => {
        for (const at of ['plain', 'a', 'x/node_modules'])
          o.mkdirSync(`${ROOT}/${at}`, { recursive: true });
        o.writeFileSync(`${ROOT}/plain/.rifty-install-stamp.json`, o.readFileBytesSync(RECORD));
        o.writeFileSync(`${ROOT}/plain/aa.txt`, enc.encode('a'));
        o.symlinkSync(`${P}/plain`, `${ROOT}/a/node_modules`);
      });
      expect(exitCode).toBe(1);
      expect(names(owner, `${ROOT}/x/node_modules`)).toEqual(host === 'coi' ? [] : ['aa.txt']);
    });

    it('cp -r node_modules/. into another name: the record goes with the rest, in the batch too', async () => {
      const { fs: _fs, owner, guard } = await guest(host);
      owner.mkdirSync(`${ROOT}/backup`, {});
      const batches: string[][] = [];
      const namespace = createProjectTerminalNamespace({
        layout: createGuestLayout(P, ROOT),
        fileSystem: owner,
        ...(guard
          ? {
              mutationGuard: ((batch, run) => {
                batches.push(batch.map((i) => ('path' in i ? i.path : i.targetPath)));
                return guard(batch, run);
              }) as VfsMutationGuard,
            }
          : {}),
      });
      const shell = new Shell({
        cwd: P,
        fileSystem: namespace.fileSystem,
        ...(namespace.mutationGuard ? { mutationGuard: namespace.mutationGuard } : {}),
      });
      expect((await shell.run('cp -r node_modules/. backup')).exitCode).toBe(0);
      expect(owner.existsSync(`${ROOT}/backup/.rifty-install-stamp.json`)).toBe(true);
      if (host === 'coi')
        expect(batches.flat()).toContain(`${ROOT}/backup/.rifty-install-stamp.json`);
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

// Only the guard's refusal, which names the record's place, leaves a record out: any other answer of
// the store for the same pair is the copy's error (a closed OPFS replica answers EPERM at `/`).
describe('a store that refuses the record itself', () => {
  const CODES: readonly VfsErrorCode[] = [
    ...(['EPERM', 'EACCES', 'EROFS', 'EBUSY', 'EIO', 'EDQUOT', 'ENOENT', 'EINVAL'] as const),
  ];
  const FROM = '/a/node_modules';
  const TO = '/b/node_modules';
  const NAME = '.rifty-install-stamp.json';
  const answers = CODES.flatMap((code) =>
    ['/', `${FROM}/${NAME}`, `${TO}/${NAME}`].map((at) => [code, at] as const),
  ).filter(([code, at]) => code !== 'EPERM' || at === '/');

  function store(code: VfsErrorCode, at: string): void {
    const fs = new MemoryFsSync();
    for (const dir of [FROM, TO]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${FROM}/${NAME}`, enc.encode('{}'));
    fs.copyFileSync = () => {
      throw new VfsError(code, at);
    };
    setSyncMirror(fs);
  }

  it('an error with no path: that error', async () => {
    store('EPERM', '/');
    syncMirror().copyFileSync = () => {
      throw Object.assign(new Error('denied'), { code: 'EPERM' });
    };
    const fs = loadBuiltin('fs') as unknown as Guest['fs'];
    for (const [, copy] of TREE_WAYS)
      expect(await codeOf(() => copy(fs, FROM, TO))).toMatch(/^EPERM/);
  });

  it.each(answers)('%s at %s: the error of fs.cp* and cp -r', async (code, at) => {
    store(code, at);
    const fs = loadBuiltin('fs') as unknown as Guest['fs'];
    for (const [, copy] of TREE_WAYS) expect(await codeOf(() => copy(fs, FROM, TO))).toMatch(code);
    const { exitCode, stderr } = await new Shell({ cwd: '/' }).run(`cp -r ${FROM}/. ${TO}`);
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/^cp: ./);
  });
});
