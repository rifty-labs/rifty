import { describe, expect, it } from 'vitest';
import { VfsError } from './errors.ts';
import { ShmVfsMirrorClient, ShmVfsPublisher } from './shm-mirror.ts';
import { MemoryFsSync } from './sync-mirror.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

function expectVfsError(fn: () => unknown, code: string): void {
  try {
    fn();
    expect.unreachable(`expected VfsError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(VfsError);
    expect((err as VfsError).code).toBe(code);
  }
}

describe('ShmVfsPublisher + ShmVfsMirrorClient', () => {
  it('mirrors initial tree and every read/metadata call with exact stat parity', () => {
    const raw = new MemoryFsSync();
    raw.mkdirSync('/a/b', { recursive: true, mode: 0o750 });
    raw.writeFileSync('/a/b/hello.txt', enc.encode('hello world'), 0o640);
    raw.symlinkSync('./hello.txt', '/a/b/link.txt');

    const pub = new ShmVfsPublisher(raw);
    const client = new ShmVfsMirrorClient(pub.buffers);

    expect(client.existsSync('/a/b/hello.txt')).toBe(true);
    expect(client.existsSync('/a/b/missing.txt')).toBe(false);
    expect(client.existsSync('/a/b/hello.txt/child')).toBe(false);
    expect(client.statSync('/a/b/hello.txt')).toEqual(raw.statSync('/a/b/hello.txt'));
    expect(client.statSync('/a')).toEqual(raw.statSync('/a'));
    expect(client.statSync('/a/b')).toEqual(raw.statSync('/a/b'));
    expect(client.statSyncOrNull('/a/b/hello.txt')).toEqual(raw.statSyncOrNull('/a/b/hello.txt'));
    expect(client.statSyncOrNull('/a/b/nope')).toBeNull();
    expect(client.statSyncOrNull('/a/b/hello.txt/sub')).toBeNull();
    expect(client.lstatSync('/a/b/link.txt')).toEqual(raw.lstatSync('/a/b/link.txt'));
    expect(client.readlinkSync('/a/b/link.txt')).toBe('./hello.txt');
    expect(client.readdirSync('/a/b')).toEqual(raw.readdirSync('/a/b'));
    expect(client.realpathSync('/a/b/hello.txt')).toBe('/a/b/hello.txt');
    expect(dec.decode(client.readFileBytesSync('/a/b/hello.txt')!)).toBe('hello world');
    expect(dec.decode(client.readFileRangeSync('/a/b/hello.txt', 6, 5)!)).toBe('world');
    expect(dec.decode(client.readFileRangeSync('/a/b/hello.txt', 100, 5)!)).toBe('');

    // Error parity: ELINK, ENOENT, ENOTDIR, EISDIR, EINVAL
    expectVfsError(() => client.statSync('/a/b/link.txt'), 'ELINK');
    expectVfsError(() => client.statSyncOrNull('/a/b/link.txt'), 'ELINK');
    expectVfsError(() => client.existsSync('/a/b/link.txt'), 'ELINK');
    expectVfsError(() => client.statSync('/a/b/link.txt/sub'), 'ELINK');
    expectVfsError(() => client.lstatSync('/a/b/link.txt/sub'), 'ELINK');
    expectVfsError(() => client.statSync('/a/b/nope'), 'ENOENT');
    expectVfsError(() => client.lstatSync('/a/b/hello.txt/sub'), 'ENOTDIR');
    expectVfsError(() => client.readdirSync('/a/b/hello.txt'), 'ENOTDIR');
    expectVfsError(() => client.readFileBytesSync('/a/b'), 'EISDIR');
    expectVfsError(() => client.readlinkSync('/a/b/hello.txt'), 'EINVAL');
  });

  it('tracks incremental writes, single/multi range writes, renames, copies, deletes, and metadata edits', () => {
    const raw = new MemoryFsSync();
    const pub = new ShmVfsPublisher(raw);
    const client = new ShmVfsMirrorClient(pub.buffers);

    // mkdir recursive + idempotent repeat
    pub.mkdirSync('/proj/src/sub', { recursive: true });
    expect(client.statSync('/proj/src/sub')).toEqual(raw.statSync('/proj/src/sub'));
    expect(client.statSync('/proj')).toEqual(raw.statSync('/proj'));
    pub.mkdirSync('/proj/src/sub', { recursive: true });

    // writeFileSync + overwrite
    pub.writeFileSync('/proj/src/a.js', enc.encode('const x = 1;'));
    expect(dec.decode(client.readFileBytesSync('/proj/src/a.js')!)).toBe('const x = 1;');
    expect(client.statSync('/proj/src/a.js')).toEqual(raw.statSync('/proj/src/a.js'));

    // copyFileSync (CoW content slab reuse)
    pub.copyFileSync('/proj/src/a.js', '/proj/src/b.js');
    expect(dec.decode(client.readFileBytesSync('/proj/src/b.js')!)).toBe('const x = 1;');
    expect(client.statSync('/proj/src/b.js')).toEqual(raw.statSync('/proj/src/b.js'));

    // Single-chunk writeFileRangeSync into empty file publishes directly to slab
    pub.writeFileSync('/proj/src/tar.js', new Uint8Array(0));
    pub.writeFileRangeSync('/proj/src/tar.js', enc.encode('extracted!'), 0);
    expect(dec.decode(client.readFileBytesSync('/proj/src/tar.js')!)).toBe('extracted!');
    expect(client.statSync('/proj/src/tar.js')).toEqual(raw.statSync('/proj/src/tar.js'));

    // Second writeFileRangeSync invalidates slab pointer -> returns null for content, keeps exact stat
    pub.writeFileRangeSync('/proj/src/tar.js', enc.encode(' more'), null);
    expect(client.statSync('/proj/src/tar.js')).toEqual(raw.statSync('/proj/src/tar.js'));
    expect(client.readFileBytesSync('/proj/src/tar.js')).toBeNull();
    // Read-through cache stores RPC bytes and invalidates on next write
    client.cacheReadThrough('/proj/src/tar.js', enc.encode('extracted! more'), client.currentSeq());
    expect(dec.decode(client.readFileBytesSync('/proj/src/tar.js')!)).toBe('extracted! more');
    expect(dec.decode(client.readFileRangeSync('/proj/src/tar.js', 11, 4)!)).toBe('more');
    pub.writeFileRangeSync('/proj/src/tar.js', enc.encode('!'), null);
    expect(client.readFileBytesSync('/proj/src/tar.js')).toBeNull();

    // chmod + utimes + lutimes preserve content & children
    pub.chmodSync('/proj/src/a.js', 0o755);
    pub.utimes('/proj/src/a.js', 1000, 2000);
    expect(client.statSync('/proj/src/a.js')).toEqual(raw.statSync('/proj/src/a.js'));
    expect(dec.decode(client.readFileBytesSync('/proj/src/a.js')!)).toBe('const x = 1;');

    // symlink + lutimes
    pub.symlinkSync('a.js', '/proj/src/sym');
    pub.lutimesSync('/proj/src/sym', 3000, 4000);
    expect(client.lstatSync('/proj/src/sym')).toEqual(raw.lstatSync('/proj/src/sym'));
    expect(client.readlinkSync('/proj/src/sym')).toBe('a.js');

    // rename subtree
    pub.renameSync('/proj/src', '/proj/lib');
    expect(client.existsSync('/proj/src')).toBe(false);
    expect(client.existsSync('/proj/lib/a.js')).toBe(true);
    expect(dec.decode(client.readFileBytesSync('/proj/lib/a.js')!)).toBe('const x = 1;');
    expect(client.readdirSync('/proj')).toEqual(raw.readdirSync('/proj'));
    expect(client.statSync('/proj')).toEqual(raw.statSync('/proj'));

    // rmSync recursive
    pub.rmSync('/proj/lib', { recursive: true });
    expect(client.existsSync('/proj/lib')).toBe(false);
    expect(client.readdirSync('/proj')).toEqual(raw.readdirSync('/proj'));
  });

  it('supports read-only overlay merging (npmMount) and later sibling writes', () => {
    const raw = new MemoryFsSync();
    raw.mkdirSync('/ws/guest', { recursive: true });
    const pub = new ShmVfsPublisher(raw);
    const client = new ShmVfsMirrorClient(pub.buffers);

    const image = new MemoryFsSync();
    image.mkdirSync('/ws/guest/usr/local/bin', { recursive: true });
    image.mkdirSync('/ws/guest/usr/local/lib/node_modules/npm', { recursive: true });
    image.writeFileSync('/ws/guest/usr/local/lib/node_modules/npm/index.js', enc.encode('npm'));
    image.symlinkSync('../lib/node_modules/npm/index.js', '/ws/guest/usr/local/bin/npm');

    pub.publishOverlay(image, '/ws/guest');
    expect(client.existsSync('/ws/guest/usr/local/lib/node_modules/npm/index.js')).toBe(true);
    expect(
      dec.decode(client.readFileBytesSync('/ws/guest/usr/local/lib/node_modules/npm/index.js')!),
    ).toBe('npm');
    expect(client.readlinkSync('/ws/guest/usr/local/bin/npm')).toBe(
      '../lib/node_modules/npm/index.js',
    );

    // Later authority creates /ws/guest/usr/local/bin and adds pnpm beside npm
    pub.mkdirSync('/ws/guest/usr/local/bin', { recursive: true });
    pub.writeFileSync('/ws/guest/usr/local/bin/pnpm', enc.encode('pnpm'));
    const names = client.readdirSync('/ws/guest/usr/local/bin')!.map((e) => e.name);
    expect(names).toEqual(['npm', 'pnpm']);
    expect(client.readlinkSync('/ws/guest/usr/local/bin/npm')).toBe(
      '../lib/node_modules/npm/index.js',
    );
    expect(dec.decode(client.readFileBytesSync('/ws/guest/usr/local/bin/pnpm')!)).toBe('pnpm');
  });

  it('compacts cleanly when metaSab or contentSab fills up', () => {
    const raw = new MemoryFsSync();
    // Tiny buffers force repeated compaction + content reclamation
    const pub = new ShmVfsPublisher(raw, { metaBytes: 4096, contentBytes: 4096 });
    const client = new ShmVfsMirrorClient(pub.buffers);

    pub.mkdirSync('/tmp', { recursive: true });
    for (let i = 0; i < 60; i++) {
      const p = `/tmp/f-${i}.txt`;
      pub.writeFileSync(p, enc.encode(`payload-${i}-${'x'.repeat(120)}`));
      if (i >= 5) pub.rmSync(`/tmp/f-${i - 5}.txt`, {});
    }
    // Verify client catches up cleanly across multiple generations
    expect(client.readdirSync('/tmp')).toEqual(raw.readdirSync('/tmp'));
    for (let i = 55; i < 60; i++) {
      const p = `/tmp/f-${i}.txt`;
      expect(dec.decode(client.readFileBytesSync(p)!)).toBe(`payload-${i}-${'x'.repeat(120)}`);
    }
    expect(client.existsSync('/tmp/f-0.txt')).toBe(false);
  });

  it('lazily publishes multi-chunk files on first Owner read and guards read-through cache with seq', () => {
    const raw = new MemoryFsSync();
    const pub = new ShmVfsPublisher(raw);
    const client = new ShmVfsMirrorClient(pub.buffers);

    pub.mkdirSync('/dir/sub', { recursive: true });
    pub.writeFileSync('/dir/sub/big.bin', new Uint8Array(0));
    pub.writeFileRangeSync('/dir/sub/big.bin', enc.encode('part1-'), 0);
    pub.writeFileRangeSync('/dir/sub/big.bin', enc.encode('part2'), null);
    // Multi-chunk write left contentOffset=-1
    expect(client.readFileBytesSync('/dir/sub/big.bin')).toBeNull();
    // Stale seq prevents populating cachedBytes after a concurrent same-size mutation
    const staleSeq = client.currentSeq();
    pub.writeFileRangeSync('/dir/sub/big.bin', enc.encode('part3'), 6);
    client.cacheReadThrough('/dir/sub/big.bin', enc.encode('part1-part2'), staleSeq);
    expect(client.readFileBytesSync('/dir/sub/big.bin')).toBeNull();
    // Matching seq populates cachedBytes
    const freshSeq = client.currentSeq();
    client.cacheReadThrough('/dir/sub/big.bin', enc.encode('part1-part3'), freshSeq);
    expect(dec.decode(client.readFileBytesSync('/dir/sub/big.bin')!)).toBe('part1-part3');
    // First Owner read (e.g. fs.readFileHead) lazily publishes into contentSab
    expect(dec.decode(pub.readFileBytesSync('/dir/sub/big.bin'))).toBe('part1-part3');
    // Now client reads directly from contentSab with 0 RPCs
    expect(dec.decode(client.readFileBytesSync('/dir/sub/big.bin')!)).toBe('part1-part3');
  });
});
