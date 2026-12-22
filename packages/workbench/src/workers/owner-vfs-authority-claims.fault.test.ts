import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import { INSTALL_STAMP_BASENAME, installStampPath } from '../glue/install-stamp.ts';
import { InstallClaimGuard } from './install-claim-guard.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';

const enc = new TextEncoder();
const claim = installStampPath;

function owner(fixture: Record<string, string>, initialRoots?: readonly string[]) {
  const store = new MemoryFsSync();
  store.loadFixture(fixture);
  const composition = createOwnerVfsAuthorityComposition(store, {
    ownerEpoch: 'claims',
    ...(initialRoots ? { initialRoots } : {}),
  });
  // Main's decision: the same guard walking the store, no index.
  const walk = new InstallClaimGuard(store);
  return { store, walk, ...composition };
}

/** `op` fails with EPERM naming `path`, or succeeds when `path` is null. */
function expectClaim(op: () => void, path: string | null): void {
  if (path === null) {
    op();
    return;
  }
  let thrown: unknown;
  try {
    op();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(VfsError);
  expect(thrown).toMatchObject({
    code: 'EPERM',
    path,
    message: `EPERM: reserved install-stamp authority claim path: ${path}`,
  });
}

function renameDecision(walk: InstallClaimGuard, source: string, target: string) {
  return walk.firstInTransfer(source, target) ?? walk.firstInSubtree(target);
}

describe('owner claim index answers as the store walk (main)', () => {
  const S = INSTALL_STAMP_BASENAME;
  it.each([
    ['one claim', [`/p/a/node_modules/${S}`], `/p/a/node_modules/${S}`],
    // Walk order is per-segment localeCompare: x before Y, unlike code-unit order.
    [
      'two claims',
      [`/p/a/Y/node_modules/${S}`, `/p/a/x/node_modules/${S}`],
      `/p/a/x/node_modules/${S}`,
    ],
    [
      'a claim under a claim-shaped directory',
      [`/p/a/node_modules/${S}/x/node_modules/${S}`],
      `/p/a/node_modules/${S}`,
    ],
  ])('refuses rm and rename of a directory holding %s', (_name, files, expected) => {
    const fixture: Record<string, string> = { '/p/b/keep.js': 'k' };
    for (const file of files) fixture[file] = '{}';
    const { authority, walk } = owner(fixture);
    expect(walk.firstInSubtree('/p/a')).toBe(expected);
    expect(renameDecision(walk, '/p/a', '/p/moved')).toBe(expected);
    expectClaim(() => authority.renameSync('/p/a', '/p/moved'), expected);
    expectClaim(() => authority.rmSync('/p/a', { recursive: true }), expected);
    expectClaim(() => authority.rmSync('/p', { recursive: true }), walk.firstInSubtree('/p'));
  });

  it('refuses a directory whose child becomes a claim on the target side only', () => {
    const { authority, walk } = owner({
      [`/p/src/${INSTALL_STAMP_BASENAME}`]: '{}',
      '/p/src/index.js': 'x',
    });
    const expected = `/p/node_modules/${INSTALL_STAMP_BASENAME}`;
    expect(renameDecision(walk, '/p/src', '/p/node_modules')).toBe(expected);
    expectClaim(() => authority.renameSync('/p/src', '/p/node_modules'), expected);
    // Elsewhere the same file is an ordinary entry.
    authority.renameSync('/p/src', '/p/lib');
    expect(authority.versionOf(`/p/lib/${INSTALL_STAMP_BASENAME}`)).not.toBeNull();
  });

  it('defers to the walk when a target-side claim meets a nested one', () => {
    const { authority, walk } = owner({
      [`/p/src/${INSTALL_STAMP_BASENAME}`]: '{}',
      [`/p/src/z/node_modules/${INSTALL_STAMP_BASENAME}`]: '{}',
    });
    const expected = renameDecision(walk, '/p/src', '/p/node_modules');
    expect(expected).toBe(`/p/node_modules/${INSTALL_STAMP_BASENAME}`);
    expectClaim(() => authority.renameSync('/p/src', '/p/node_modules'), expected);
  });

  it('follows claims through write, removal, re-creation and moves of their parents', () => {
    const { authority, installStampClaims, walk } = owner({ '/p/app/package.json': '{}' });
    expectClaim(() => authority.renameSync('/p/app', '/p/app2'), null);
    authority.renameSync('/p/app2', '/p/app');

    installStampClaims.write('/p/app', enc.encode('{}'), { mkdirTree: true });
    expect(walk.firstInSubtree('/p')).toBe(claim('/p/app'));
    expectClaim(() => authority.renameSync('/p/app', '/p/moved'), claim('/p/app'));
    expectClaim(
      () => authority.rmSync('/p/app/node_modules', { recursive: true }),
      claim('/p/app'),
    );

    installStampClaims.remove('/p/app');
    expect(walk.firstInSubtree('/p')).toBeNull();
    authority.renameSync('/p/app', '/p/moved');
    authority.mkdirSync('/p/app', { recursive: true });

    installStampClaims.write('/p/moved', enc.encode('{}'), { mkdirTree: true });
    expectClaim(() => authority.renameSync('/p/app', '/p/app3'), null);
    expectClaim(() => authority.rmSync('/p', { recursive: true }), claim('/p/moved'));
    // The claim moves with nothing: its directory is removed only after the claim.
    installStampClaims.remove('/p/moved');
    authority.rmSync('/p', { recursive: true });
    expect(authority.versionOf('/p')).toBeNull();
    authority.mkdirSync('/p/moved', { recursive: true });
    expectClaim(() => authority.rmSync('/p', { recursive: true }), null);
  });

  it('never reaches a claim through a link, in either direction', () => {
    const { authority, store, walk } = owner({
      [claim('/p/app')]: '{}',
      '/p/app/index.js': 'x',
      '/p/q/keep.js': 'k',
    });
    authority.symlinkSync('/p/app', '/p/q/into');
    authority.symlinkSync('../q', '/p/app/node_modules/out');
    expect(walk.firstInSubtree('/p/q')).toBeNull();
    expectClaim(() => authority.renameSync('/p/q', '/p/r'), null);
    expectClaim(() => authority.rmSync('/p/r', { recursive: true }), null);
    expect(store.existsSync(claim('/p/app'))).toBe(true);
    expectClaim(() => authority.rmSync('/p/app/node_modules/out', {}), null);
    expectClaim(() => authority.rmSync('/p/app', { recursive: true }), claim('/p/app'));
  });

  it('counts a claim-shaped link the store already held', () => {
    const store = new MemoryFsSync();
    store.mkdirSync('/p/app/node_modules', { recursive: true });
    store.symlinkSync('../x', claim('/p/app'));
    const { authority } = createOwnerVfsAuthorityComposition(store, { ownerEpoch: 'claims' });
    expect(new InstallClaimGuard(store).firstInSubtree('/p')).toBe(claim('/p/app'));
    expectClaim(() => authority.rmSync('/p/app', { recursive: true }), claim('/p/app'));
  });

  it('defers to the walk at a directory holding another logical root', () => {
    const { authority, walk } = owner({ [claim('/.rifty/app')]: '{}', [claim('/w/app')]: '{}' }, [
      '/',
      '/.rifty',
    ]);
    expect(walk.firstInSubtree('/')).toBe(claim('/.rifty/app'));
    expectClaim(() => authority.rmSync('/', { recursive: true }), claim('/.rifty/app'));
    expectClaim(() => authority.rmSync('/.rifty', { recursive: true }), claim('/.rifty/app'));
    expectClaim(() => authority.rmSync('/w', { recursive: true }), claim('/w/app'));
  });

  it('defers to the walk where a logical root is not listed below its parent', () => {
    class HiddenRoot extends MemoryFsSync {
      override readdirSync(path: string) {
        const entries = super.readdirSync(path);
        return path === '/' ? entries.filter((entry) => entry.name !== '.rifty') : entries;
      }
    }
    const store = new HiddenRoot();
    store.loadFixture({ [claim('/.rifty/app')]: '{}', '/w/index.js': 'x' });
    const { authority } = createOwnerVfsAuthorityComposition(store, {
      ownerEpoch: 'claims',
      initialRoots: ['/', '/.rifty'],
    });
    expectClaim(() => authority.rmSync('/.rifty/app', { recursive: true }), claim('/.rifty/app'));
    expect(new InstallClaimGuard(store).firstInSubtree('/')).toBeNull();
    expectClaim(() => authority.rmSync('/', { recursive: true }), null);
  });

  it('reads the store only inside the subtree it removes or moves', () => {
    const fixture: Record<string, string> = { [claim('/p/far')]: '{}' };
    for (let index = 0; index < 50; index += 1) fixture[`/p/far/pkg${index}/index.js`] = 'x';
    fixture['/p/near/a/b.js'] = 'b';
    const { authority, store } = owner(fixture);
    const readdir = vi.spyOn(store, 'readdirSync');
    authority.renameSync('/p/near', '/p/moved');
    authority.rmSync('/p/moved', { recursive: true });
    const read = readdir.mock.calls.map(([path]) => path);
    expect(read.length).toBeGreaterThan(0);
    expect(read.filter((path) => !/^\/p\/(near|moved)(\/|$)/.test(path))).toEqual([]);
    expect(authority.versionOf('/p/near/a/b.js')).toBeNull();
    expect(authority.versionOf('/p/moved')).toBeNull();
    expect(authority.snapshot().entries.map((entry) => entry.path)).not.toContain('/p/moved/a');
  });
});
