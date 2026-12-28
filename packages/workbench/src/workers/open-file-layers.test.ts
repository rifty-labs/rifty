/**
 * ADR-0645 through the owner's wrappers: a change by an open file meets the policy, the journal and the
 * namespace of the path the file has at that moment; a file with no name left has none of them.
 */
import type { FsSync } from '@riftydev/vfs';
import { MemoryFsSync, layeredFile } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { installStampPath } from '../glue/install-stamp.ts';
import { createGuestLayout } from './guest-layout.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import { createNoCoiProjectFs } from './no-coi-project-fs.ts';
import {
  type OwnerVfsAuthority,
  createOwnerVfsAuthority,
  createOwnerVfsAuthorityComposition,
} from './owner-vfs-authority.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const at = (fs: FsSync, path: string) => new TextDecoder().decode(fs.readFileBytesSync(path));
const code = (c: string) => expect.objectContaining({ code: c });

function store(): MemoryFsSync {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/scratch', { recursive: true });
  fs.writeFileSync('/scratch/a', bytes('AAAA'));
  return fs;
}

describe('the Workbench owner’s journal', () => {
  const versions = (fs: OwnerVfsAuthority, paths: readonly string[]) =>
    paths.map((p) => JSON.stringify(fs.versionOf(p)));

  it('each kind of change is one revision of the file’s path of that moment, and of no other', () => {
    const fs = createOwnerVfsAuthority(store());
    const f = fs.openFileSync('/scratch/a');
    fs.renameSync('/scratch/a', '/scratch/b');
    fs.writeFileSync('/scratch/a', bytes('other'));
    for (const change of [
      () => f.writeRangeSync(bytes('zz'), 0),
      () => f.truncateSync(3),
      () => f.utimes(1, 2),
      () => f.chmodSync(0o600),
    ]) {
      const revision = fs.treeRevision;
      const [a, b] = versions(fs, ['/scratch/a', '/scratch/b']);
      change();
      const now = versions(fs, ['/scratch/a', '/scratch/b']);
      expect([fs.treeRevision, now[0] === a, now[1] === b]).toEqual([revision + 1, true, false]);
    }
    expect([at(fs, '/scratch/a'), at(fs, '/scratch/b')]).toEqual(['other', 'zzA']);
  });

  it('a file with no name: a change is no revision, and the new file’s version stands', () => {
    const fs = createOwnerVfsAuthority(store());
    const f = fs.openFileSync('/scratch/a');
    fs.rmSync('/scratch/a', {});
    fs.writeFileSync('/scratch/a', bytes('other'));
    const before = [fs.treeRevision, ...versions(fs, ['/scratch/a', '/scratch'])];
    f.writeRangeSync(bytes('zz'), null);
    f.truncateSync(9);
    f.utimes(1, 2);
    f.chmodSync(0o600);
    expect([fs.treeRevision, ...versions(fs, ['/scratch/a', '/scratch'])]).toEqual(before);
    expect([f.statSync().size, at(fs, '/scratch/a')]).toEqual([9, 'other']);
  });

  it('an install claim opened by its path takes no change', () => {
    const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(store());
    installStampClaims.write('/scratch', bytes('claim'), { mkdirTree: true });
    const revision = authority.treeRevision;
    const f = authority.openFileSync(installStampPath('/scratch'));
    expect(() => f.writeRangeSync(bytes('x'), 0)).toThrow(/reserved/);
    expect(() => f.truncateSync(0)).toThrow(/reserved/);
    expect(authority.treeRevision).toBe(revision);
    f.chmodSync(0o600);
    expect(authority.statSync(installStampPath('/scratch')).mode).toBe(0o600);
    expect(at(authority, installStampPath('/scratch'))).toBe('claim');
  });
});

describe('the guest’s namespace', () => {
  function guest() {
    const inner = store();
    inner.mkdirSync('/cache/pkg', { recursive: true });
    inner.writeFileSync('/cache/pkg/x', bytes('x'));
    const layout = createGuestLayout('/home/project', '/scratch');
    const paths: string[] = [];
    const counted = new Proxy(inner, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== 'openFileSync') return typeof value === 'function' ? value.bind(target) : value;
        return (asked: string) => {
          const file = target.openFileSync(asked);
          const path = (p: string) => {
            paths.push(p);
            return p;
          };
          return layeredFile(file, { path });
        };
      },
    });
    const fs = new ProjectTerminalFsSync(counted, {
      ...layout,
      mounts: [{ area: 'twin', guest: '/.rifty/twins/pkg', owner: '/cache/pkg' }, ...layout.mounts],
    });
    return { inner, fs, paths };
  }

  it('gives the guest’s path of the file; a write asks for no path (each one is an exchange)', () => {
    const { inner, fs, paths } = guest();
    const f = fs.openFileSync('/home/project/a');
    fs.renameSync('/home/project/a', '/home/project/b');
    f.writeRangeSync(bytes('zz'), 0);
    expect([paths, at(inner, '/scratch/b')]).toEqual([[], 'zzAA']);
    expect(f.pathSync()).toBe('/home/project/b');
    fs.rmSync('/home/project/b', {});
    expect(f.pathSync()).toBeNull();
  });

  it('a read-only twin’s file: read, never changed', () => {
    const { inner, fs } = guest();
    const f = fs.openFileSync('/.rifty/twins/pkg/x');
    expect(new TextDecoder().decode(f.readRangeSync(0, 9))).toBe('x');
    for (const change of [
      () => f.writeRangeSync(bytes('zz'), 0),
      () => f.truncateSync(0),
      () => f.utimes(1, 2),
      () => f.chmodSync(0o600),
    ])
      expect(change).toThrow(code('EROFS'));
    expect(at(inner, '/cache/pkg/x')).toBe('x');
  });

  it('an error of a file with no name keeps its code', () => {
    const { inner, fs } = guest();
    inner.mkdirSync('/scratch/d', {});
    const d = fs.openFileSync('/home/project/d');
    fs.rmSync('/home/project/d', { recursive: true });
    expect(() => d.readRangeSync(0, 1)).toThrow(code('EISDIR'));
  });

  it('a directory only the namespace shows opens and stats', () => {
    const { fs } = guest();
    const d = fs.openFileSync('/home');
    expect([d.statSync().isDirectory, d.pathSync()]).toEqual([true, '/home']);
    expect(() => d.readRangeSync(0, 1)).toThrow(code('EISDIR'));
    expect(() => fs.openFileSync('/none')).toThrow(code('ENOENT'));
  });
});

describe('the SDK’s wrappers', () => {
  it('the project’s read-only paths are judged at the path of the moment', () => {
    const raw = store();
    raw.mkdirSync('/scratch/ro', {});
    const project = createNoCoiProjectFs(createInstallClaimFs(raw).fs);
    project.activate({ root: '/scratch', readonlyPaths: ['/scratch/ro'] });
    const f = project.fs.openFileSync('/scratch/a');
    f.writeRangeSync(bytes('zz'), 0);
    expect([at(raw, '/scratch/a'), project.effects()]).toEqual(['zzAA', 'yes']);
    raw.renameSync('/scratch/a', '/scratch/ro/a');
    expect(() => f.writeRangeSync(bytes('no'), 0)).toThrow(code('EROFS'));
    expect(() => f.chmodSync(0o600)).toThrow(code('EROFS'));
    raw.rmSync('/scratch/ro/a', {});
    f.writeRangeSync(bytes('!'), null);
    expect(new TextDecoder().decode(f.readRangeSync(0, 9))).toBe('zzAA!');
  });

  it('an install claim takes no change', () => {
    const { fs, claims } = createInstallClaimFs(new MemoryFsSync());
    claims.write('/project', bytes('claim'), { mkdirTree: true });
    const f = fs.openFileSync(installStampPath('/project'));
    expect(() => f.writeRangeSync(bytes('x'), 0)).toThrow(/reserved/);
    f.chmodSync(0o600);
    expect(fs.statSync(installStampPath('/project')).mode).toBe(0o600);
    expect(at(fs, installStampPath('/project'))).toBe('claim');
  });
});
