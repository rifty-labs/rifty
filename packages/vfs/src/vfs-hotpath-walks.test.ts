import { describe, expect, it } from 'vitest';
import { VfsError } from './errors.ts';
import { LayeredFsSync, type TemplateEntry, type TemplateIndex } from './layered-fs-sync.ts';
import { LinkResolvingFsSync } from './links.ts';
import { DirNode } from './memory-backend.ts';
import { socketTarget } from './socket-file.ts';
import { MemoryFsSync, createMemoryFs } from './sync-mirror.ts';

const T0 = 1_700_000_000_000;
const bytes = new Uint8Array([1, 2, 3]);

function makeTemplate(
  entries: Record<
    string,
    { dir?: boolean; bytes?: Uint8Array; mode?: number; link?: string; mtimeMs?: number }
  >,
): { index: TemplateIndex; childrenCalls: Map<string, number> } {
  const map = new Map<string, TemplateEntry>();
  const kids = new Map<string, string[]>();
  const empty = new Uint8Array(0);
  for (const [path, spec] of Object.entries(entries)) {
    const t = spec.mtimeMs ?? T0;
    const dir = spec.dir === true;
    map.set(path, {
      dir,
      bytes: spec.bytes ?? empty,
      mode: spec.link !== undefined ? 0o777 : (spec.mode ?? (dir ? 0o755 : 0o644)),
      link: spec.link,
      mtimeMs: t,
      atimeMs: t + 1,
      ctimeMs: t + 2,
      birthtimeMs: t + 3,
    });
    if (dir && !kids.has(path)) kids.set(path, []);
    if (path !== '/') {
      const cut = path.lastIndexOf('/');
      const parent = cut === 0 ? '/' : path.slice(0, cut);
      const name = path.slice(cut + 1);
      const list = kids.get(parent) ?? [];
      list.push(name);
      kids.set(parent, list);
    }
  }
  for (const list of kids.values()) list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const childrenCalls = new Map<string, number>();
  const index: TemplateIndex = {
    get: (p) => map.get(p),
    children: (p) => {
      childrenCalls.set(p, (childrenCalls.get(p) ?? 0) + 1);
      return kids.get(p) ?? [];
    },
  };
  return { index, childrenCalls };
}

describe('MemoryBackend O(1) subdirCount & single-walk statOrNull / lstatOrNull', () => {
  it('maintains exact nlink across mkdir, recursive mkdir, rm, rename, overwrite, and symlinks', () => {
    const { fsSync } = createMemoryFs();
    expect(fsSync.statSync('/').nlink).toBe(2);

    fsSync.mkdirSync('/a', {});
    fsSync.mkdirSync('/a/b/c', { recursive: true });
    fsSync.writeFileSync('/a/file.txt', bytes);
    fsSync.symlinkSync('/a/b', '/a/link-to-dir');
    fsSync.symlinkSync('/a/file.txt', '/a/link-to-file');
    expect(fsSync.statSync('/').nlink).toBe(3);
    expect(fsSync.statSync('/a').nlink).toBe(3); // only /a/b is a subdir, not files or symlinks
    expect(fsSync.statSync('/a/b').nlink).toBe(3);
    expect(fsSync.statSync('/a/b/c').nlink).toBe(2);

    // Removing a symlink or file does not change parent nlink
    fsSync.rmSync('/a/link-to-dir', {});
    fsSync.rmSync('/a/file.txt', {});
    expect(fsSync.statSync('/a').nlink).toBe(3);

    // Overwriting a file with writeFileSync or renameSync does not change parent nlink
    fsSync.writeFileSync('/a/f1', bytes);
    fsSync.writeFileSync('/a/f2', bytes);
    fsSync.renameSync('/a/f1', '/a/f2');
    expect(fsSync.statSync('/a').nlink).toBe(3);

    // Same-parent dir rename preserves parent nlink
    fsSync.renameSync('/a/b', '/a/b2');
    expect(fsSync.statSync('/a').nlink).toBe(3);
    expect(fsSync.statSync('/a/b2').nlink).toBe(3);

    // Cross-parent dir rename decrements source parent and increments destination parent
    fsSync.mkdirSync('/dst', {});
    expect(fsSync.statSync('/').nlink).toBe(4);
    fsSync.renameSync('/a/b2', '/dst/moved');
    expect(fsSync.statSync('/a').nlink).toBe(2);
    expect(fsSync.statSync('/dst').nlink).toBe(3);

    // Dir replacing empty dir in same parent decrements parent nlink by 1
    fsSync.mkdirSync('/dst/empty1', {});
    fsSync.mkdirSync('/dst/empty2', {});
    expect(fsSync.statSync('/dst').nlink).toBe(5);
    fsSync.renameSync('/dst/empty1', '/dst/empty2');
    expect(fsSync.statSync('/dst').nlink).toBe(4);

    // Dir replacing empty dir across parents: src parent -1, dst parent unchanged
    fsSync.mkdirSync('/a/src-dir', {});
    expect(fsSync.statSync('/a').nlink).toBe(3);
    fsSync.renameSync('/a/src-dir', '/dst/empty2');
    expect(fsSync.statSync('/a').nlink).toBe(2);
    expect(fsSync.statSync('/dst').nlink).toBe(4);

    // Recursive rm removes subdir from parent count
    fsSync.rmSync('/dst/moved', { recursive: true });
    expect(fsSync.statSync('/dst').nlink).toBe(3);

    // Recursive rm of root resets root nlink to 2
    fsSync.rmSync('/', { recursive: true });
    expect(fsSync.statSync('/').nlink).toBe(2);
    fsSync.mkdirSync('/fresh', {});
    expect(fsSync.statSync('/').nlink).toBe(3);
  });

  it('maintains DirNode.subdirCount in O(1) on wide directories across all stat variants', () => {
    const { fsSync, backend } = createMemoryFs();
    fsSync.mkdirSync('/wide', {});
    for (let i = 0; i < 500; i++) {
      fsSync.mkdirSync(`/wide/d${i}`, {});
      fsSync.writeFileSync(`/wide/f${i}`, bytes);
    }
    const wide = backend.resolve('/wide');
    expect(wide).toBeInstanceOf(DirNode);
    expect((wide as DirNode).subdirCount).toBe(500);
    expect(fsSync.statSyncOrNull('/wide')?.nlink).toBe(502);
    expect(fsSync.statSync('/wide').nlink).toBe(502);
    expect(fsSync.lstatSync('/wide').nlink).toBe(502);
    expect(fsSync.lstatSyncOrNull('/wide')?.nlink).toBe(502);

    fsSync.rmSync('/wide/d0', {});
    expect((wide as DirNode).subdirCount).toBe(499);
    expect(fsSync.statSyncOrNull('/wide')?.nlink).toBe(501);

    fsSync.rmSync('/', { recursive: true });
    expect(backend.root.subdirCount).toBe(0);
    expect(fsSync.statSync('/').nlink).toBe(2);
  });

  it('statSyncOrNull and lstatSyncOrNull handle misses, file-as-parent, and symlinks in one walk', () => {
    const fsSync = new MemoryFsSync();
    fsSync.writeFileSync('/file.txt', bytes);
    fsSync.symlinkSync('/file.txt', '/sym');
    expect(fsSync.statSyncOrNull('/missing')).toBeNull();
    expect(fsSync.statSyncOrNull('/file.txt/child')).toBeNull();
    expect(fsSync.statSyncOrNull('/file.txt')?.size).toBe(3);
    expect(() => fsSync.statSyncOrNull('/sym')).toThrow(VfsError);
    expect(() => fsSync.statSyncOrNull('/sym/child')).toThrow(VfsError);

    expect(fsSync.lstatSyncOrNull('/missing')).toBeNull();
    expect(fsSync.lstatSyncOrNull('/sym')?.isSymbolicLink).toBe(true);
    expect(() => fsSync.lstatSyncOrNull('/file.txt/child')).toThrow(
      expect.objectContaining({ code: 'ENOTDIR' }),
    );
    expect(() => fsSync.lstatSyncOrNull('/sym/child')).toThrow(
      expect.objectContaining({ code: 'ELINK', path: '/sym' }),
    );
  });
});

describe('LayeredFsSync non-materializing statSyncOrNull / statSync / lstatSync', () => {
  const fixture = () =>
    makeTemplate({
      '/': { dir: true, mode: 0o755 },
      '/pkg': { dir: true, mode: 0o750 },
      '/pkg/sub1': { dir: true, mode: 0o755 },
      '/pkg/sub1/a.js': { bytes: new Uint8Array([10, 20, 30, 40]), mode: 0o644 },
      '/pkg/sub2': { dir: true, mode: 0o700 },
      '/pkg/readme.md': { bytes: new Uint8Array([1, 2]), mode: 0o600 },
      '/pkg/link': { link: 'sub1/a.js' },
    });

  it('does not materialize untouched lazy directories and matches materialized FsStat field-for-field', () => {
    const { index, childrenCalls } = fixture();
    const fs = new LayeredFsSync(index);

    const beforeRoot = fs.statSyncOrNull('/');
    const beforePkg = fs.statSyncOrNull('/pkg');
    const beforeSub1 = fs.statSyncOrNull('/pkg/sub1');
    const beforeFile = fs.statSyncOrNull('/pkg/sub1/a.js');
    const beforeLink = fs.lstatSyncOrNull('/pkg/link');

    // Repeated statSyncOrNull on /pkg must hit the cached subdir count (no extra children('/pkg') call)
    const countAfterFirst = childrenCalls.get('/pkg') ?? 0;
    expect(fs.statSyncOrNull('/pkg')).toEqual(beforePkg);
    expect(childrenCalls.get('/pkg')).toBe(countAfterFirst);

    // None of /pkg or /pkg/sub1 was materialized: describe() still emits /pkg as a lazy row
    const described: { kind: string; path: string }[] = [];
    fs.describe((node) => described.push({ kind: node.kind, path: node.path }));
    expect(described).toContainEqual({ kind: 'lazy', path: '/pkg' });

    // Force full materialization of /pkg and /pkg/sub1 via readdirSync
    fs.readdirSync('/pkg');
    fs.readdirSync('/pkg/sub1');

    // Every field — including nlink, mode, size, mtime, atime, and stable metadata.ino — must match
    expect(fs.statSync('/').nlink).toBe(beforeRoot?.nlink);
    expect(fs.statSync('/pkg')).toEqual(beforePkg);
    expect(fs.statSync('/pkg/sub1')).toEqual(beforeSub1);
    expect(fs.statSync('/pkg/sub1/a.js')).toEqual(beforeFile);
    expect(fs.lstatSync('/pkg/link')).toEqual(beforeLink);
  });

  it('tracks exact nlink across template whiteout (rm), upper subdir add, upper subdir delete, and forgetReads', () => {
    const { index } = fixture();
    const fs = new LayeredFsSync(index);

    // Untouched lazy dir: /pkg has sub1 and sub2 -> nlink = 4
    expect(fs.statSyncOrNull('/pkg')?.nlink).toBe(4);
    expect(fs.existsSync('/pkg/sub1/a.js')).toBe(true);
    expect(fs.existsSync('/pkg/missing')).toBe(false);

    // Whiteout / delete a template subdir
    fs.rmSync('/pkg/sub2', { recursive: true });
    expect(fs.statSyncOrNull('/pkg')?.nlink).toBe(3);
    expect(fs.statSyncOrNull('/pkg/sub2')).toBeNull();

    // Add an upper subdir over template dir
    fs.mkdirSync('/pkg/upper-sub', {});
    expect(fs.statSyncOrNull('/pkg')?.nlink).toBe(4);

    // Delete the upper subdir
    fs.rmSync('/pkg/upper-sub', {});
    expect(fs.statSyncOrNull('/pkg')?.nlink).toBe(3);

    // Restore sub2's sibling state on a fresh instance and verify forgetReads releases read caches and keeps exact lazy nlink
    const { index: index2, childrenCalls: calls2 } = fixture();
    const fs2 = new LayeredFsSync(index2);
    expect(fs2.statSyncOrNull('/pkg')?.nlink).toBe(4);
    const beforeForgetCalls = calls2.get('/pkg') ?? 0;
    expect(beforeForgetCalls).toBe(1);
    const inoBeforeForget = fs2.statSyncOrNull('/pkg/sub1/a.js')?.metadata?.ino;
    fs2.forgetReads();
    // forgetReads() clears read-only caches (#lowerInos and #lowerSubdirCount) so what was only read is not held
    expect(fs2.statSyncOrNull('/pkg')?.nlink).toBe(4);
    expect(calls2.get('/pkg')).toBe(beforeForgetCalls + 1);
    expect(fs2.statSyncOrNull('/pkg/sub1/a.js')?.metadata?.ino).not.toBe(inoBeforeForget);
  });

  it('keeps stable ino before and after materialization even for long template paths (>16 KiB)', () => {
    const seg = 'a'.repeat(200);
    const entries: Record<string, { dir?: boolean; bytes?: Uint8Array }> = { '/': { dir: true } };
    let cur = '';
    for (let i = 0; i < 85; i++) {
      cur = `${cur}/${seg}${i}`;
      entries[cur] = { dir: true };
    }
    const deepFile = `${cur}/leaf.js`;
    expect(deepFile.length).toBeGreaterThan(16_383);
    entries[deepFile] = { bytes };
    const { index } = makeTemplate(entries);
    const fs = new LayeredFsSync(index);

    const lazyStat1 = fs.statSyncOrNull(deepFile);
    const lazyStat2 = fs.statSyncOrNull(deepFile);
    expect(lazyStat1?.metadata?.ino).toBeDefined();
    expect(lazyStat2?.metadata?.ino).toBe(lazyStat1?.metadata?.ino);

    // Materialize the containing directory and confirm the same inode is preserved
    fs.readdirSync(cur);
    expect(fs.statSync(deepFile).metadata?.ino).toBe(lazyStat1?.metadata?.ino);
  });

  it('preserves chmod/utimes on a lazy dir, upper ELINK path on renamed lazy dir, and ENOTDIR on file mid-path', () => {
    const { index } = fixture();
    const fs = new LayeredFsSync(index);

    // chmod + utimes on /pkg leaves /pkg lazy while updating its own mode/times
    fs.chmodSync('/pkg', 0o711);
    fs.utimes('/pkg', T0 + 100, T0 + 200);
    const st = fs.statSyncOrNull('/pkg');
    expect(st?.mode).toBe(0o711);
    expect(st?.atime).toBe(T0 + 100);
    expect(st?.mtime).toBe(T0 + 200);
    expect(st?.nlink).toBe(4);

    // Renaming a lazy template dir keeps ELINK reported in UPPER coordinates
    fs.renameSync('/pkg', '/moved');
    expect(fs.statSyncOrNull('/moved')?.nlink).toBe(4);
    expect(() => fs.statSyncOrNull('/moved/link')).toThrow(
      expect.objectContaining({ code: 'ELINK', path: '/moved/link' }),
    );
    expect(() => fs.statSyncOrNull('/moved/link/inside')).toThrow(
      expect.objectContaining({ code: 'ELINK', path: '/moved/link' }),
    );

    // File mid-path inside untouched lazy subtree
    expect(fs.statSyncOrNull('/moved/readme.md/child')).toBeNull();
    expect(() => fs.statSync('/moved/readme.md/child')).toThrow(
      expect.objectContaining({ code: 'ENOTDIR' }),
    );
    expect(() => fs.lstatSync('/moved/readme.md/child')).toThrow(
      expect.objectContaining({ code: 'ENOTDIR' }),
    );
    expect(() => fs.lstatSyncOrNull('/moved/readme.md/child')).toThrow(
      expect.objectContaining({ code: 'ENOTDIR' }),
    );
  });
});

describe('LinkResolvingFsSync non-throwing probes & socket/loop semantics', () => {
  it('distinguishes ELOOP between statSyncOrNull (null) and lookupOrNull (throws ELOOP)', () => {
    const store = new MemoryFsSync();
    store.symlinkSync('/b', '/a');
    store.symlinkSync('/a', '/b');
    store.symlinkSync(socketTarget('sock-1', 0o600), '/sock');
    const view = new LinkResolvingFsSync(store);

    expect(view.existsSync('/a')).toBe(false);
    expect(view.statSyncOrNull('/a')).toBeNull();
    expect(() =>
      view.lookupOrNull({ entry: '/a', path: '/a', slashed: false, name: 'a' }, true),
    ).toThrow(expect.objectContaining({ code: 'ELOOP' }));
    expect(
      view.lookupOrNull({ entry: '/a', path: '/a', slashed: false, name: 'a' }, false)
        ?.isSymbolicLink,
    ).toBe(true);

    // Path socket behavior
    expect(view.existsSync('/sock')).toBe(true);
    expect(view.statSyncOrNull('/sock')?.socket).toBe('sock-1');
    expect(
      view.lookupOrNull({ entry: '/sock', path: '/sock', slashed: false, name: 'sock' }, true)
        ?.socket,
    ).toBe('sock-1');
    expect(
      view.lookupOrNull({ entry: '/sock', path: '/sock/.', slashed: true, name: 'sock' }, true),
    ).toBeNull();
    expect(() =>
      view.lookupOrNull({ entry: '/sock', path: '/sock/.', slashed: true, name: 'sock' }, false),
    ).toThrow(expect.objectContaining({ code: 'ENOTDIR' }));
  });
});
