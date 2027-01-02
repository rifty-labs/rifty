import * as nodeFs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Shell } from '@riftydev/shell';
/**
 * A program removes `node_modules/.rifty-install-stamp.json` (ADR-0261 correction 2026-12-28): the
 * removal revokes the claim first, then answers as Node's unlink/rm of that file; forgery stays EPERM.
 * COI: the owner's guarded mutation (package FIFO, revoke with its flush) over `OwnerVfsAuthority`, as
 * runtime-js' fs handlers call it. no-COI: the Worker's `InstallClaimFs`.
 */
import type { FsSync, VfsMutationIntent } from '@riftydev/vfs';
import { guardVfsMutations } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { installArtifactIdentity } from '../glue/install-artifact-identity.ts';
import {
  type InstallStampAuthority,
  type InstallStampClaimIo,
  createInstallStampAuthority,
} from '../glue/install-stamp-authority.ts';
import { installStampPath, readInstallStampSync, stampTrusted } from '../glue/install-stamp.ts';
import {
  applyPackageAwareHostCommit,
  createPackageMutationExecutor,
} from '../glue/package-mutation-executor.ts';
import { createGuestLayout } from './guest-layout.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import {
  type PackageAcquisitionProject,
  createPackageAcquisitionAuthority,
} from './package-acquisition-authority.ts';
import { canonicalTransitions } from './package-acquisition-support.ts';
import { createProjectTerminalNamespace } from './project-terminal-namespace.ts';

const ROOT = '/workspace';
const RECORD = installStampPath(ROOT);
const PACKAGE_JSON = '{"name":"app","dependencies":{"pkg":"1.0.0"}}\n';
const enc = new TextEncoder();
const dec = new TextDecoder();
const project = (root: string): PackageAcquisitionProject => ({
  projectId: root,
  root,
  slug: root,
  identity: installArtifactIdentity,
});

/** An installed tree (`pkg`, `.bin`) and a trusted claim of it at `root`. */
async function install(fs: FsSync, stamps: InstallStampAuthority, root = ROOT) {
  fs.mkdirSync(`${root}/node_modules/pkg`, { recursive: true });
  fs.mkdirSync(`${root}/node_modules/.bin`, { recursive: true });
  fs.writeFileSync(`${root}/package.json`, enc.encode(PACKAGE_JSON));
  fs.writeFileSync(`${root}/node_modules/pkg/index.js`, enc.encode('code'));
  const claim = await stamps.demote(project(root));
  const promoted = await stamps.promote(
    { ...project(root), packageJsonText: PACKAGE_JSON },
    { epoch: claim.epoch, packages: 1 },
  );
  if (promoted.status !== 'trusted') throw new Error(`setup: ${JSON.stringify(promoted)}`);
}

/** Node 24.16.0 over a file at the record's place: ENOTDIR (scratch oracle, 2026-12-28). */
const BELOW_RECORD = [
  ['unlinkSync', {}],
  ['rmSync', {}],
  ['rmSync force', { force: true }],
] as const;

const trusted = (stamps: InstallStampAuthority, root = ROOT) =>
  stamps.check({ root, slug: root }).then(({ status }) => status);

async function coi(flush?: () => Promise<{ failures: []; total: 0 }>) {
  const { vfs, fsSync } = createMemoryFs();
  const { authority: owner, installStampClaims } = createOwnerVfsAuthorityComposition(fsSync, {
    ownerEpoch: 'owner',
    initialRoots: ['/'],
  });
  const stamps = createInstallStampAuthority({ vfs, fsSync: owner, claimIo: installStampClaims });
  await install(owner, stamps);
  const packages = createPackageAcquisitionAuthority({
    stamps,
    ...(flush ? { stampTransition: { flush } } : {}),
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
    fs: owner,
    assertPortablePaths: (paths) => owner.assertPortablePaths(paths),
    activeProject: () => project(ROOT),
  });
  /** As runtime-js' `fs.*` handlers: the intent, then the call in the guard's turn. */
  const program = <T>(intents: readonly VfsMutationIntent[], apply: () => T) =>
    new Promise<T>((resolve) =>
      resolve(
        guardVfsMutations((batch, run) => mutations.guardedMutationNow(batch, run), intents, apply),
      ),
    );
  return { owner, stamps, program, mutations, claims: installStampClaims };
}

describe('COI: a program removes the install record', () => {
  it.each([
    ['unlinkSync (rimraf walk)', {}],
    ['rmSync recursive force (npm ci, each entry)', { recursive: true, force: true }],
    ['rmSync force', { force: true }],
  ] as const)('%s revokes the claim first, then succeeds as on Node', async (_name, options) => {
    // At its flush: is anything at the record still trusted?
    const flushes: boolean[] = [];
    const { owner, stamps, program } = await coi(async () => {
      const stamp = readInstallStampSync(owner, ROOT);
      flushes.push(stamp !== null && stampTrusted(stamp));
      return { failures: [], total: 0 };
    });
    let flushedBeforeApply: number | undefined;
    await program([{ kind: 'rm', path: RECORD }], () => {
      flushedBeforeApply = flushes.length;
      owner.rmSync(RECORD, options);
    });
    expect(flushedBeforeApply).toBe(1);
    expect(flushes).toEqual([false]);
    // The rest of the walk, as Node sees it.
    expect(owner.existsSync(RECORD)).toBe(false);
    expect(owner.readdirSync(`${ROOT}/node_modules`).map(({ name }) => name)).toEqual([
      '.bin',
      'pkg',
    ]);
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/node_modules/pkg/index.js`))).toBe('code');
    for (const path of [`${ROOT}/node_modules/pkg/index.js`])
      await program([{ kind: 'rm', path }], () => owner.rmSync(path, {}));
    for (const path of [
      `${ROOT}/node_modules/pkg`,
      `${ROOT}/node_modules/.bin`,
      `${ROOT}/node_modules`,
    ])
      await program([{ kind: 'rm', path }], () => owner.rmSync(path, {}));
    expect(owner.existsSync(`${ROOT}/node_modules`)).toBe(false);
    await expect(trusted(stamps)).resolves.toBe('absent');
  });

  it('a record that is not there: ENOENT as Node, nothing with force', async () => {
    const { owner, program } = await coi();
    await program([{ kind: 'rm', path: RECORD }], () => owner.rmSync(RECORD, {}));
    await expect(
      program([{ kind: 'rm', path: RECORD }], () => owner.rmSync(RECORD, {})),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await program([{ kind: 'rm', path: RECORD }], () => owner.rmSync(RECORD, { force: true }));
    // Out of any slot too.
    expect(() => owner.rmSync(RECORD, {})).toThrowError(
      expect.objectContaining({ code: 'ENOENT' }),
    );
  });

  it('removes the record once per slot: a second removal of it in the same call is ENOENT', async () => {
    const { owner, stamps, program } = await coi();
    const intents: VfsMutationIntent[] = [
      { kind: 'rm', path: RECORD },
      { kind: 'rm', path: RECORD },
    ];
    await expect(
      program(intents, () => {
        owner.rmSync(RECORD, {});
        owner.rmSync(RECORD, {});
      }),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(trusted(stamps)).resolves.toBe('absent');
  });

  // Node removes nothing a call never reached: the record stays, untrusted.
  it("a slot's revocation it did not use for a removal ends with the slot", async () => {
    const { owner, stamps, program } = await coi();
    await expect(
      program([{ kind: 'rm', path: RECORD }], () => {
        throw new Error('the caller ended first');
      }),
    ).rejects.toThrowError('the caller ended first');
    expect(owner.existsSync(RECORD)).toBe(true);
    expect(() => owner.rmSync(RECORD, {})).toThrowError(/EPERM/);
    await expect(trusted(stamps)).resolves.toBe('absent');
  });

  // As in Node's tree, where no claim was ever written: npm's hidden lockfile stays as fresh.
  it('leaves the time of node_modules as it was', async () => {
    const { owner, program } = await coi();
    owner.utimes(`${ROOT}/node_modules`, 1000, 2000);
    await program([{ kind: 'rm', path: RECORD }], () => owner.rmSync(RECORD, {}));
    expect(owner.statSync(`${ROOT}/node_modules`).mtime).toBe(2000);
  });

  it('a removal outside the guarded mutation is still refused: nothing revoked it', async () => {
    const { owner, stamps } = await coi();
    expect(() => owner.rmSync(RECORD, {})).toThrowError(/EPERM/);
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });

  // chmod is no forgery: it reaches the record and keeps the claim (package-mutation-executor.test.ts).
  it.each([
    [
      'write',
      [{ kind: 'write', path: RECORD }],
      (o: FsSync) => o.writeFileSync(RECORD, enc.encode('{}')),
    ],
    ['mkdir', [{ kind: 'mkdir', path: RECORD }], (o: FsSync) => o.mkdirSync(RECORD, {})],
    ['utimes', [{ kind: 'utimes', path: RECORD }], (o: FsSync) => o.utimes(RECORD, 1, 2)],
    [
      'copy to',
      [{ kind: 'copy', sourcePath: `${ROOT}/package.json`, targetPath: RECORD }],
      (o: FsSync) => o.copyFileSync(`${ROOT}/package.json`, RECORD),
    ],
    [
      'rename to',
      [{ kind: 'rename', sourcePath: `${ROOT}/package.json`, targetPath: RECORD }],
      (o: FsSync) => o.renameSync(`${ROOT}/package.json`, RECORD),
    ],
    [
      'rename from',
      [{ kind: 'rename', sourcePath: RECORD, targetPath: '/saved.json' }],
      (o: FsSync) => o.renameSync(RECORD, '/saved.json'),
    ],
    [
      'symlink',
      [{ kind: 'symlink', path: RECORD }],
      (o: FsSync) => o.symlinkSync('../package.json', RECORD),
    ],
  ] as const)('%s at the record stays EPERM and keeps the claim', async (_name, intents, apply) => {
    const { owner, stamps, program } = await coi();
    const before = owner.readFileBytesSync(RECORD);
    await expect(program(intents, () => apply(owner))).rejects.toThrowError(/EPERM/);
    expect(owner.readFileBytesSync(RECORD)).toEqual(before);
    expect(owner.existsSync('/saved.json')).toBe(false);
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });

  // As `git rm` of a tracked record: its paths resolve in the slot, the record is no removal there.
  it('a contents-scoped batch removing the record stays EPERM before anything applies', async () => {
    const { owner, stamps, program } = await coi();
    let applied = false;
    const intents: VfsMutationIntent[] = [
      { kind: 'replace-contents', path: ROOT },
      { kind: 'rm', path: RECORD },
    ];
    await expect(
      program(intents, () => {
        applied = true;
      }),
    ).rejects.toThrowError(/EPERM/);
    expect(applied).toBe(false);
    expect(owner.existsSync(RECORD)).toBe(true);
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });

  // ADR-0261 correction 2027-01-01: a copy forges only at its target.
  it('copy from the record to an ordinary path: ok, the same bytes, the claim stays trusted', async () => {
    const { owner, stamps, program } = await coi();
    await program([{ kind: 'copy', sourcePath: RECORD, targetPath: '/saved.json' }], () =>
      owner.copyFileSync(RECORD, '/saved.json'),
    );
    expect(owner.readFileBytesSync('/saved.json')).toEqual(owner.readFileBytesSync(RECORD));
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });

  it('a copy of the record vouches for nothing: edited and removed as any file', async () => {
    const { owner, stamps, program } = await coi();
    const copy = () =>
      program([{ kind: 'copy', sourcePath: RECORD, targetPath: '/saved.json' }], () =>
        owner.copyFileSync(RECORD, '/saved.json'),
      );
    await copy();
    await program([{ kind: 'write', path: '/saved.json' }], () =>
      owner.writeFileSync('/saved.json', enc.encode('edited')),
    );
    expect(dec.decode(owner.readFileBytesSync('/saved.json'))).toBe('edited');
    await program([{ kind: 'rm', path: '/saved.json' }], () => owner.rmSync('/saved.json', {}));
    expect(owner.existsSync('/saved.json')).toBe(false);
    await expect(trusted(stamps)).resolves.toBe('trusted');
    await copy();
    await program([{ kind: 'rm', path: RECORD }], () => owner.rmSync(RECORD, {}));
    expect(owner.existsSync('/saved.json')).toBe(true);
    await expect(trusted(stamps)).resolves.not.toBe('trusted');
  });

  it.each(COPY_BACK)(
    'a copy of the record (%s) %s onto its place is refused, record %s',
    async (made, how, record) => {
      const { owner, stamps, program } = await coi();
      await makeCopy(owner, made, (intents, apply) => program(intents, apply));
      if (record === 'removed')
        await program([{ kind: 'rm', path: RECORD }], () => owner.rmSync(RECORD, {}));
      const before = owner.existsSync(RECORD) ? owner.readFileBytesSync(RECORD) : null;
      // A directory onto node_modules, which holds packages: ENOTEMPTY before the copy is judged, as
      // rename(2) answers. The copy's bytes never land there either way.
      if (how === 'moved with its directory')
        await expect(program(...back(owner, how))).rejects.toMatchObject({ code: 'ENOTEMPTY' });
      else await expect(program(...back(owner, how))).rejects.toThrowError(RESERVED);
      const after = owner.existsSync(RECORD) ? owner.readFileBytesSync(RECORD) : null;
      expect(after).toEqual(before);
      if (record === 'kept') await expect(trusted(stamps)).resolves.toBe('trusted');
    },
  );

  it.each(BELOW_RECORD)(
    '%s below the record answers as Node and keeps the claim',
    async (_name, options) => {
      const { owner, stamps, program } = await coi();
      const below = `${RECORD}/x`;
      await expect(
        program([{ kind: 'rm', path: below }], () => owner.rmSync(below, options)),
      ).rejects.toMatchObject({ code: 'ENOTDIR' });
      await expect(trusted(stamps)).resolves.toBe('trusted');
    },
  );

  // Not a program: the page's Files keeps refusing it (boundary of this change).
  it('the page removing the record is still refused and keeps the claim', async () => {
    const { owner, stamps, mutations } = await coi();
    const expectedVersion = owner.versionOf(RECORD);
    if (!expectedVersion) throw new Error('setup: the record has no version');
    await expect(
      applyPackageAwareHostCommit(owner, mutations, ROOT, {
        kind: 'remove',
        operationId: 'remove-record',
        path: RECORD,
        expectedVersion,
      }),
    ).rejects.toThrowError(/EPERM/);
    expect(owner.existsSync(RECORD)).toBe(true);
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });

  // Whatever else one batch does at that root, its removal still finds the record there. The
  // executor gives one transition per root today: these rows hold the merge to it.
  it.each([
    ['a revoke', { mode: 'revoke', root: ROOT }],
    ['a demote', { mode: 'demote', project: project(ROOT) }],
  ] as const)('merged with %s of the same root, the revocation stays in place', (_name, other) => {
    const inPlace = { mode: 'revoke', root: ROOT, inPlace: true } as const;
    for (const both of [
      [inPlace, other],
      [other, inPlace],
    ])
      expect(canonicalTransitions(both, () => {})).toEqual([inPlace]);
  });

  it("a nested project's record: its claim goes, the outer one stays", async () => {
    const { owner, stamps, program } = await coi();
    const inner = `${ROOT}/sub`;
    await install(owner, stamps, inner);
    const record = installStampPath(inner);
    await program([{ kind: 'rm', path: record }], () => owner.rmSync(record, {}));
    await expect(trusted(stamps, inner)).resolves.toBe('absent');
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });
});

/** Typed in the project terminal over the owner, its guard the package FIFO. */
async function terminal(
  line: string,
  before?: (claims: InstallStampClaimIo, owner: FsSync, stamps: InstallStampAuthority) => unknown,
) {
  const { owner, stamps, mutations, claims } = await coi();
  await before?.(claims, owner, stamps);
  const namespace = createProjectTerminalNamespace({
    layout: createGuestLayout('/home/project', ROOT),
    fileSystem: owner,
    mutationGuard: (batch, run) => mutations.guardedMutationNow(batch, run),
  });
  namespace.fileSystem.mkdirSync('/tmp', { recursive: true });
  const shell = new Shell({
    cwd: '/home/project',
    fileSystem: namespace.fileSystem,
    mutationGuard: namespace.mutationGuard,
  });
  const { exitCode, stderr } = await shell.run(line);
  return { exitCode, stderr, owner, stamps, tmp: namespace.fileSystem.existsSync('/tmp/x') };
}

describe('COI: typed in the terminal', () => {
  // bash 5 over the same files (scratch oracle, 2026-12-28): exit 0, what is listed left.
  it.each([
    ['rm node_modules/.rifty-install-stamp.json', ['.bin', 'pkg']],
    ['rm -r node_modules/.[!.]* node_modules/*', []],
  ])('%s: exit 0 as bash, the claim gone', async (line, left) => {
    const { exitCode, stderr, owner, stamps } = await terminal(line);
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
    expect(owner.readdirSync(`${ROOT}/node_modules`).map(({ name }) => name)).toEqual(left);
    await expect(trusted(stamps)).resolves.toBe('absent');
  });

  // Bytes no reader trusts (not JSON, or another root's claim): no claim, the removal is as Node's.
  it.each([
    ['not JSON', 'x'],
    ['another root', JSON.stringify({ root: '/elsewhere' })],
  ])('rm of a record of %s: exit 0 as bash', async (_name, text) => {
    const { exitCode, stderr, owner } = await terminal(
      'rm node_modules/.rifty-install-stamp.json',
      (claims) => claims.write(ROOT, enc.encode(text), { mkdirTree: false }),
    );
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
    expect(owner.existsSync(RECORD)).toBe(false);
  });

  // A move to another mount is a rename of the record: EPERM as on main, nothing lost.
  it('mv of the record to another mount stays EPERM and keeps the claim', async () => {
    const { exitCode, stderr, owner, stamps, tmp } = await terminal(
      'mv node_modules/.rifty-install-stamp.json /tmp/x',
    );
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/EPERM/);
    expect(owner.existsSync(RECORD)).toBe(true);
    expect(tmp).toBe(false);
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });
});

/** The text main gives for any ingress at the record (`reservedInstallClaimError`). */
const RESERVED = `EPERM: reserved install-stamp authority claim path: ${RECORD}`;

/** A copy of the record at `/saved.json`: by `copyFileSync` (ADR-0261 correction 2027-01-01), or its
 * bytes read and written (main's way too); `edited` then changed. */
const COPY_BACK = (['copied', 'written', 'copied, edited', 'written, edited'] as const).flatMap(
  (made) =>
    (['renamed', 'copied', 'moved with its directory'] as const).flatMap((how) =>
      (['kept', 'removed'] as const).map((record) => [made, how, record] as const),
    ),
);

type Program = (intents: readonly VfsMutationIntent[], apply: () => void) => Promise<unknown>;

async function makeCopy(fs: FsSync, made: (typeof COPY_BACK)[number][0], program: Program) {
  await program([{ kind: 'mkdir', path: '/saved' }], () => fs.mkdirSync('/saved', {}));
  const to = '/saved/.rifty-install-stamp.json';
  if (made.startsWith('copied'))
    await program([{ kind: 'copy', sourcePath: RECORD, targetPath: to }], () =>
      fs.copyFileSync(RECORD, to),
    );
  else {
    const bytes = fs.readFileBytesSync(RECORD);
    await program([{ kind: 'write', path: to }], () => fs.writeFileSync(to, bytes));
  }
  if (made.endsWith('edited'))
    await program([{ kind: 'write', path: to }], () => fs.writeFileSync(to, enc.encode('{}')));
}

/** The intents and the call that put the copy back at the record's place. */
function back(
  fs: FsSync,
  how: (typeof COPY_BACK)[number][1],
): [readonly VfsMutationIntent[], () => void] {
  const from = '/saved/.rifty-install-stamp.json';
  if (how === 'renamed')
    return [
      [{ kind: 'rename', sourcePath: from, targetPath: RECORD }],
      () => fs.renameSync(from, RECORD),
    ];
  if (how === 'copied')
    return [
      [{ kind: 'copy', sourcePath: from, targetPath: RECORD }],
      () => fs.copyFileSync(from, RECORD),
    ];
  // A directory holding the copy renamed to `node_modules`.
  const tree = `${ROOT}/node_modules`;
  return [
    [{ kind: 'rename', sourcePath: '/saved', targetPath: tree }],
    () => fs.renameSync('/saved', tree),
  ];
}

function noCoi() {
  const { vfs, fsSync: memory } = createMemoryFs();
  const { fs, claims } = createInstallClaimFs(memory);
  const stamps = createInstallStampAuthority({
    runtimeTier: 'no-coi',
    vfs,
    fsSync: fs,
    claimIo: claims,
  });
  return { fs, stamps };
}

describe('no-COI: a program removes the install record', () => {
  it.each([
    ['unlinkSync (rimraf walk)', {}],
    ['rmSync recursive force (npm ci, each entry)', { recursive: true, force: true }],
  ] as const)('%s revokes the claim and succeeds as on Node', async (_name, options) => {
    const { fs, stamps } = noCoi();
    await install(fs, stamps);
    fs.rmSync(RECORD, options);
    expect(fs.existsSync(RECORD)).toBe(false);
    expect(fs.readdirSync(`${ROOT}/node_modules`).map(({ name }) => name)).toEqual(['.bin', 'pkg']);
    fs.rmSync(`${ROOT}/node_modules/pkg/index.js`, {});
    for (const path of ['pkg', '.bin', ''].map((name) => `${ROOT}/node_modules/${name}`))
      fs.rmSync(path.replace(/\/$/, ''), {});
    expect(fs.existsSync(`${ROOT}/node_modules`)).toBe(false);
    await expect(trusted(stamps)).resolves.toBe('absent');
  });

  it('leaves the time of node_modules as it was', async () => {
    const { fs, stamps } = noCoi();
    await install(fs, stamps);
    fs.utimes(`${ROOT}/node_modules`, 1000, 2000);
    fs.rmSync(RECORD, {});
    expect(fs.statSync(`${ROOT}/node_modules`).mtime).toBe(2000);
  });

  it('a record that is not there: ENOENT as Node, nothing with force', async () => {
    const { fs, stamps } = noCoi();
    await install(fs, stamps);
    fs.rmSync(RECORD, {});
    expect(() => fs.rmSync(RECORD, {})).toThrowError(expect.objectContaining({ code: 'ENOENT' }));
    fs.rmSync(RECORD, { force: true });
  });

  it.each([
    ['write', (fs: FsSync) => fs.writeFileSync(RECORD, enc.encode('{}'))],
    ['mkdir', (fs: FsSync) => fs.mkdirSync(RECORD, {})],
    ['utimes', (fs: FsSync) => fs.utimes(RECORD, 1, 2)],
    ['copy to', (fs: FsSync) => fs.copyFileSync(`${ROOT}/package.json`, RECORD)],
    ['rename to', (fs: FsSync) => fs.renameSync(`${ROOT}/package.json`, RECORD)],
    ['rename from', (fs: FsSync) => fs.renameSync(RECORD, '/saved.json')],
    ['symlink', (fs: FsSync) => fs.symlinkSync('../package.json', RECORD)],
  ] as const)('%s at the record stays EPERM and keeps the claim', async (_name, apply) => {
    const { fs, stamps } = noCoi();
    await install(fs, stamps);
    const before = fs.readFileBytesSync(RECORD);
    expect(() => apply(fs)).toThrowError(/EPERM/);
    expect(fs.readFileBytesSync(RECORD)).toEqual(before);
    expect(fs.existsSync('/saved.json')).toBe(false);
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });

  // ADR-0261 correction 2027-01-01: a copy forges only at its target.
  it('copy from the record to an ordinary path: ok, the same bytes, the claim stays trusted', async () => {
    const { fs, stamps } = noCoi();
    await install(fs, stamps);
    fs.copyFileSync(RECORD, '/saved.json');
    expect(fs.readFileBytesSync('/saved.json')).toEqual(fs.readFileBytesSync(RECORD));
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });

  it('a copy of the record vouches for nothing: edited and removed as any file', async () => {
    const { fs, stamps } = noCoi();
    await install(fs, stamps);
    fs.copyFileSync(RECORD, '/saved.json');
    fs.writeFileSync('/saved.json', enc.encode('edited'));
    expect(dec.decode(fs.readFileBytesSync('/saved.json'))).toBe('edited');
    fs.rmSync('/saved.json', {});
    await expect(trusted(stamps)).resolves.toBe('trusted');
    fs.copyFileSync(RECORD, '/saved.json');
    fs.rmSync(RECORD, {});
    expect(fs.existsSync('/saved.json')).toBe(true);
    await expect(trusted(stamps)).resolves.not.toBe('trusted');
  });

  it.each(COPY_BACK)(
    'a copy of the record (%s) %s onto its place stays EPERM, record %s',
    async (made, how, record) => {
      const { fs, stamps } = noCoi();
      await install(fs, stamps);
      await makeCopy(fs, made, (_intents, apply) => Promise.resolve(apply()));
      if (record === 'removed') fs.rmSync(RECORD, {});
      const before = fs.existsSync(RECORD) ? fs.readFileBytesSync(RECORD) : null;
      const [, apply] = back(fs, how);
      expect(apply).toThrowError(RESERVED);
      expect(fs.existsSync(RECORD) ? fs.readFileBytesSync(RECORD) : null).toEqual(before);
      if (record === 'kept') await expect(trusted(stamps)).resolves.toBe('trusted');
    },
  );

  it.each(BELOW_RECORD)(
    '%s below the record answers as Node and keeps the claim',
    async (_name, options) => {
      const { fs, stamps } = noCoi();
      await install(fs, stamps);
      expect(() => fs.rmSync(`${RECORD}/x`, options)).toThrowError(
        expect.objectContaining({ code: 'ENOTDIR' }),
      );
      await expect(trusted(stamps)).resolves.toBe('trusted');
    },
  );

  it("a nested project's record: its claim goes, the outer one stays", async () => {
    const { fs, stamps } = noCoi();
    await install(fs, stamps);
    await install(fs, stamps, `${ROOT}/sub`);
    fs.rmSync(installStampPath(`${ROOT}/sub`), {});
    await expect(trusted(stamps, `${ROOT}/sub`)).resolves.toBe('absent');
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });
});

/**
 * A call the fs refuses at the tree, or one that leaves it as it is, keeps the record: as on
 * Node, where nothing of the tree changes. Live oracle: Node's `fs` over the same tree without the
 * record (Node's tree has none). Only a call that can remove or replace the directory revokes.
 */
const S = '/scratch';
interface TreeCall {
  readonly name: string;
  /** Sources the call takes, made first (outside the tree). */
  readonly prep?: (fs: PlainFs, at: (p: string) => string) => void;
  readonly intents: (target: string, at: (p: string) => string) => VfsMutationIntent[];
  readonly run: (fs: PlainFs, target: string, at: (p: string) => string) => void;
}
/** The calls both `FsSync` and Node's `fs` take here. */
interface PlainFs {
  mkdirSync(path: string, options: { recursive?: boolean }): void;
  writeFileSync(path: string, data: Uint8Array): void;
  renameSync(from: string, to: string): void;
  copyFileSync(from: string, to: string): void;
  symlinkSync(target: string, path: string): void;
  utimes(path: string, atime: number, mtime: number): void;
  rmSync(path: string, options: { recursive?: boolean }): void;
  readdirSync(path: string): { name: string }[];
}
const TREE_CALLS: readonly TreeCall[] = [
  {
    name: 'writeFileSync',
    intents: (t) => [{ kind: 'write', path: t }],
    run: (fs, t) => fs.writeFileSync(t, enc.encode('x')),
  },
  {
    name: 'mkdirSync',
    intents: (t) => [{ kind: 'mkdir', path: t }],
    run: (fs, t) => fs.mkdirSync(t, {}),
  },
  {
    name: 'mkdirSync recursive',
    intents: (t) => [{ kind: 'mkdir', path: t }],
    run: (fs, t) => fs.mkdirSync(t, { recursive: true }),
  },
  {
    name: 'utimes',
    intents: (t) => [{ kind: 'utimes', path: t }],
    run: (fs, t) => fs.utimes(t, 1e12, 1e12),
  },
  {
    name: 'symlinkSync at it',
    intents: (t) => [{ kind: 'symlink', path: t }],
    run: (fs, t) => fs.symlinkSync('nowhere', t),
  },
  {
    name: 'copyFileSync of a file onto it',
    prep: (fs, at) => fs.writeFileSync(at('i.txt'), enc.encode('i')),
    intents: (t, at) => [{ kind: 'copy', sourcePath: at('i.txt'), targetPath: t }],
    run: (fs, t, at) => fs.copyFileSync(at('i.txt'), t),
  },
  {
    name: 'renameSync of an empty directory onto it',
    prep: (fs, at) => fs.mkdirSync(at('e'), {}),
    intents: (t, at) => [{ kind: 'rename', sourcePath: at('e'), targetPath: t }],
    run: (fs, t, at) => fs.renameSync(at('e'), t),
  },
  {
    name: 'renameSync of a directory with a file onto it',
    prep: (fs, at) => {
      fs.mkdirSync(at('f'), {});
      fs.writeFileSync(at('f/a.txt'), enc.encode('a'));
    },
    intents: (t, at) => [{ kind: 'rename', sourcePath: at('f'), targetPath: t }],
    run: (fs, t, at) => fs.renameSync(at('f'), t),
  },
  {
    name: 'renameSync of a file onto it',
    prep: (fs, at) => fs.writeFileSync(at('h.txt'), enc.encode('h')),
    intents: (t, at) => [{ kind: 'rename', sourcePath: at('h.txt'), targetPath: t }],
    run: (fs, t, at) => fs.renameSync(at('h.txt'), t),
  },
];
const TARGETS = [
  ['the tree', `${ROOT}/node_modules`],
  ['the project', ROOT],
] as const;
/** What keeps the record with COI: these, at the tree itself (`treeOutcome`). The rest revokes, as
 * before; not pinned (`backlog/npm-client/refused-call-at-tree-drops-record`). */
const KEEPS = /^(mkdirSync|utimes|renameSync)/;

/** Node 24.16.0 over `<tmp>/workspace` as rifty's tree, no record: the call's code, or 'ok'. */
function onNode(call: TreeCall, relTarget: string, emptied = false): string {
  const base = mkdtempSync(join(tmpdir(), 'e80-'));
  const at = (p: string) => join(base, S, p);
  const node: PlainFs = {
    mkdirSync: (p, o) => nodeFs.mkdirSync(p, o),
    writeFileSync: (p, d) => nodeFs.writeFileSync(p, d),
    renameSync: (a, b) => nodeFs.renameSync(a, b),
    copyFileSync: (a, b) => nodeFs.copyFileSync(a, b),
    symlinkSync: (t, p) => nodeFs.symlinkSync(t, p),
    utimes: (p, a, m) => nodeFs.utimesSync(p, a / 1000, m / 1000),
    rmSync: (p, o) => (o.recursive ? nodeFs.rmSync(p, o) : nodeFs.rmdirSync(p)),
    readdirSync: (p) => nodeFs.readdirSync(p, { withFileTypes: true }),
  };
  try {
    nodeFs.mkdirSync(join(base, ROOT, 'node_modules'), { recursive: true });
    if (!emptied) {
      nodeFs.mkdirSync(join(base, ROOT, 'node_modules/pkg/.bin'), { recursive: true });
      nodeFs.writeFileSync(join(base, ROOT, 'node_modules/pkg/index.js'), 'code');
    }
    nodeFs.writeFileSync(join(base, ROOT, 'package.json'), PACKAGE_JSON);
    nodeFs.mkdirSync(join(base, S), { recursive: true });
    call.prep?.(node, at);
    try {
      call.run(node, join(base, relTarget), at);
      return 'ok';
    } catch (error) {
      return (error as { code: string }).code;
    }
  } finally {
    nodeFs.rmSync(base, { recursive: true, force: true });
  }
}
const codeOf = async (run: () => unknown) => {
  try {
    await run();
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
};

describe('a call the fs refuses at the tree, or that leaves it as it is, keeps the record', () => {
  for (const [where, target] of TARGETS) {
    it.each(TREE_CALLS.map((call) => [call.name, call] as const))(
      `COI: %s at ${where} answers as Node; at the tree mkdir, utimes and rename keep the record`,
      async (name, call) => {
        const { owner, stamps, program } = await coi();
        const at = (p: string) => `${S}/${p}`;
        owner.mkdirSync(S, {});
        call.prep?.(owner as unknown as PlainFs, at);
        const before = owner.readFileBytesSync(RECORD);
        const code = await codeOf(() =>
          program(call.intents(target, at), () =>
            call.run(owner as unknown as PlainFs, target, at),
          ),
        );
        expect(code).toBe(onNode(call, target));
        if (target === ROOT || !KEEPS.test(name)) return;
        expect(owner.readFileBytesSync(RECORD)).toEqual(before);
        await expect(trusted(stamps)).resolves.toBe('trusted');
      },
    );
    it.each(TREE_CALLS.map((call) => [call.name, call] as const))(
      `no-COI: %s at ${where} answers as Node; the record stays, trusted`,
      async (_name, call) => {
        const { fs, stamps } = noCoi();
        await install(fs, stamps);
        const at = (p: string) => `${S}/${p}`;
        fs.mkdirSync(S, {});
        call.prep?.(fs as unknown as PlainFs, at);
        const before = fs.readFileBytesSync(RECORD);
        const code = await codeOf(() => call.run(fs as unknown as PlainFs, target, at));
        expect(code).toBe(onNode(call, target));
        expect(fs.readFileBytesSync(RECORD)).toEqual(before);
        await expect(trusted(stamps)).resolves.toBe('trusted');
      },
    );
  }

  // rename(2) judges the source before the directory it is to replace.
  it.each([
    ['a missing source', 'scratch/none', 'workspace/node_modules', 'ENOENT'],
    ['a missing source', 'scratch/none', 'scratch/e', 'ENOENT'],
    ['a source below a file', 'scratch/h.txt/x', 'scratch/e', 'ENOTDIR'],
    [
      'a file of the tree',
      'workspace/node_modules/pkg/index.js',
      'workspace/node_modules',
      'ENOTEMPTY',
    ],
    [
      'a directory of the tree',
      'workspace/node_modules/pkg',
      'workspace/node_modules',
      'ENOTEMPTY',
    ],
  ])(
    'COI: renameSync of %s (%s) onto the directory %s: %s as on Node, the record stays',
    async (_what, from, to, expected) => {
      const prep = (fs: PlainFs, at: (p: string) => string) => {
        fs.mkdirSync(at('e'), {});
        fs.writeFileSync(at('h.txt'), enc.encode('h'));
      };
      const node = onNode(
        {
          name: 'rename',
          prep,
          intents: () => [],
          run: (fs, _target, at) => fs.renameSync(at(`../${from}`), at(`../${to}`)),
        },
        ROOT,
      );
      expect(node).toBe(expected);
      const { owner, stamps, program } = await coi();
      owner.mkdirSync(S, {});
      prep(owner as unknown as PlainFs, (p) => `${S}/${p}`);
      const before = owner.readFileBytesSync(RECORD);
      const code = await codeOf(() =>
        program([{ kind: 'rename', sourcePath: `/${from}`, targetPath: `/${to}` }], () =>
          owner.renameSync(`/${from}`, `/${to}`),
        ),
      );
      expect(code).toBe(expected);
      expect(owner.readFileBytesSync(RECORD)).toEqual(before);
      await expect(trusted(stamps)).resolves.toBe('trusted');
    },
  );

  // GNU mv removes an empty directory the other mount's one replaces; Node's tree is empty here.
  it('COI: mv of a node_modules from another mount onto one holding only the record: exit 0, revoked', async () => {
    const { exitCode, stderr, owner, stamps } = await terminal(
      'mkdir -p /tmp/b/node_modules/pkg; echo new > /tmp/b/node_modules/pkg/index.js; rm -rf node_modules/* node_modules/.bin; mv /tmp/b/node_modules .',
    );
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/node_modules/pkg/index.js`))).toBe('new\n');
    expect(owner.existsSync(RECORD)).toBe(false);
    await expect(trusted(stamps)).resolves.not.toBe('trusted');
  });

  // `cp -r` of a directory names only the directory: what it holds (package.json) is not known.
  it.each([
    ['a nested project', 'app', '.', '/home/project'],
    ['a nested project', 'app', '.', '/tmp'],
    ['a package installed in the tree', 'node_modules', '.', '/home/project'],
    ['a package installed in the tree', 'node_modules', '.', '/tmp'],
  ])(
    'COI: %s: cp -r of another %s over it, then of the first, into %s from %s: not trusted',
    async (_what, dir, into, base) => {
      const nested = dir === 'app' ? `${ROOT}/app` : `${ROOT}/node_modules/app`;
      const inner = dir === 'app' ? 'app' : 'node_modules/app';
      const version = (v: string, json: string) =>
        `mkdir -p ${base}/${v}/${inner}/node_modules/pkg; echo '${json}' > ${base}/${v}/${inner}/package.json; echo ${v} > ${base}/${v}/${inner}/node_modules/pkg/index.js`;
      const same = PACKAGE_JSON.trimEnd();
      const { exitCode, stderr, owner, stamps } = await terminal(
        `${version('v1', same)}; ${version('v2', same.replace('1.0.0', '2.0.0'))}; rm ${base}/v1/${inner}/node_modules/pkg/index.js; cp -r ${base}/v2/${dir} ${into}; cp -r ${base}/v1/${dir} ${into}`,
        (_claims, fs, authority) => install(fs, authority, nested),
      );
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
      expect(dec.decode(owner.readFileBytesSync(`${nested}/package.json`))).toBe(PACKAGE_JSON);
      expect(dec.decode(owner.readFileBytesSync(`${nested}/node_modules/pkg/index.js`))).toBe(
        'v2\n',
      );
      await expect(trusted(stamps, nested)).resolves.not.toBe('trusted');
    },
  );

  it('COI: a directory holding a copy of the record renamed onto the tree: ENOTEMPTY as Node, the record stays', async () => {
    const { owner, stamps, program } = await coi();
    owner.mkdirSync(`${S}/g`, { recursive: true });
    await program([{ kind: 'copy', sourcePath: RECORD, targetPath: `${S}/g/x` }], () =>
      owner.copyFileSync(RECORD, `${S}/g/x`),
    );
    await program(
      [{ kind: 'rename', sourcePath: `${S}/g/x`, targetPath: `${S}/g/.rifty-install-stamp.json` }],
      () => owner.renameSync(`${S}/g/x`, `${S}/g/.rifty-install-stamp.json`),
    );
    const before = owner.readFileBytesSync(RECORD);
    const target = `${ROOT}/node_modules`;
    const code = await codeOf(() =>
      program([{ kind: 'rename', sourcePath: `${S}/g`, targetPath: target }], () =>
        owner.renameSync(`${S}/g`, target),
      ),
    );
    expect(code).toBe('ENOTEMPTY');
    expect(owner.readFileBytesSync(RECORD)).toEqual(before);
    await expect(trusted(stamps)).resolves.toBe('trusted');
  });

  // What Node removes or replaces, the record goes with: revoked as before.
  it.each([
    [
      'rmSync recursive',
      (t: string) => [{ kind: 'rm', path: t }],
      (fs: PlainFs, t: string) => fs.rmSync(t, { recursive: true }),
    ],
    [
      'renameSync away',
      (t: string) => [{ kind: 'rename', sourcePath: t, targetPath: `${S}/away` }],
      (fs: PlainFs, t: string) => fs.renameSync(t, `${S}/away`),
    ],
  ] as const)(
    'COI: %s of the tree succeeds and revokes, as before',
    async (_name, intents, run) => {
      const { owner, stamps, program } = await coi();
      owner.mkdirSync(S, {});
      const target = `${ROOT}/node_modules`;
      await program(intents(target) as VfsMutationIntent[], () =>
        run(owner as unknown as PlainFs, target),
      );
      expect(owner.existsSync(RECORD)).toBe(false);
      await expect(trusted(stamps)).resolves.not.toBe('trusted');
    },
  );

  // Node's node_modules is empty where rifty's holds only the record: the call replaces it there.
  it.each([
    [
      'renameSync of an empty directory onto it',
      (t: string) => [{ kind: 'rename', sourcePath: `${S}/e`, targetPath: t }],
      (fs: PlainFs, t: string) => fs.renameSync(`${S}/e`, t),
    ],
    [
      'rmdir',
      (t: string) => [{ kind: 'rm', path: t }],
      (fs: PlainFs, t: string) => fs.rmSync(t, {}),
    ],
  ] as const)(
    'COI: %s of a tree holding only the record succeeds as on Node and revokes',
    async (name, intents, run) => {
      const { owner, stamps, program } = await coi();
      owner.mkdirSync(`${S}/e`, { recursive: true });
      for (const entry of ['pkg', '.bin'])
        await program([{ kind: 'rm', path: `${ROOT}/node_modules/${entry}` }], () =>
          owner.rmSync(`${ROOT}/node_modules/${entry}`, { recursive: true }),
        );
      await expect(trusted(stamps)).resolves.toBe('trusted');
      const target = `${ROOT}/node_modules`;
      const call = TREE_CALLS.find((c) => c.name === name);
      if (call) expect(onNode(call, target, true)).toBe('ok');
      await program(intents(target) as VfsMutationIntent[], () =>
        run(owner as unknown as PlainFs, target),
      );
      expect(owner.existsSync(RECORD)).toBe(false);
      await expect(trusted(stamps)).resolves.not.toBe('trusted');
    },
  );
});
