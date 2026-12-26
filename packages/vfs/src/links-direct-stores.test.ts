/**
 * The proofs `LinkResolvingFsSync` takes for a path's directory — `statSync(dir)` (`physical` for
 * `x/.`), `lstatSync(dir)` (the walk of an exclusive create, a rename, a hard link): the store
 * answers a directory only when no link and no file is on the way. A walking store refuses one
 * there (ADR-0596); OPFS keys its index by path, so for it the proof rests on no mutation leaving
 * an entry under a link or a file — here every such sequence, on the live store and on one
 * reopened from its replica records, against the real file system under the same calls.
 */
import * as node from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FsSync } from './fs-sync.ts';
import {
  type DecodedReplicaRecord,
  ReplicaCorruptionError,
  applyReplicaRecords,
  decodeSegment,
  emptyReplicaEntries,
  encodeSegment,
} from './opfs-replica-codec.ts';
import type { ReplicaImage, ReplicaPersistence, ReplicaRecord } from './opfs-replica-types.ts';
import { OpfsFsSync, type PairedAsyncSurface } from './opfs-sync.ts';
import { dirnameNormalized } from './path.ts';
import { MemoryFsSync } from './sync-mirror.ts';

const refuse = () => Promise.reject(new Error('no native OPFS in Node'));
const root = {
  kind: 'directory',
  name: '',
  isSameEntry: () => Promise.resolve(false),
  getFileHandle: refuse,
  getDirectoryHandle: refuse,
  removeEntry: refuse,
  resolve: () => Promise.resolve([]),
  entries: () => {
    throw new Error('no native OPFS in Node');
  },
} as unknown as FileSystemDirectoryHandle;
const surface: PairedAsyncSurface = { readFile: refuse, writeFile: refuse, rm: refuse };

/** A replica whose commits are real segments (encoded, decoded) a reopen replays. */
function replicaDisk() {
  const head: (readonly DecodedReplicaRecord[])[] = [];
  const sink: ReplicaPersistence = {
    assertWritable: () => {},
    commit: async (mutations, records) => {
      const paths = [...new Set(mutations.flatMap((operation) => operation.paths))];
      const encoded = await encodeSegment(records, paths);
      head.push(await decodeSegment(encoded.bytes, encoded.digest));
      return { base: false };
    },
    closeAfter: () => {},
  };
  return {
    open: () => new OpfsFsSync(root, surface, { replica: sink }),
    reopen(): OpfsFsSync {
      const entries = emptyReplicaEntries();
      const images = new Map<string, ReplicaImage>();
      for (const segment of head) applyReplicaRecords(entries, segment, images);
      return new OpfsFsSync(root, surface, {
        replica: replicaDisk().sink,
        initialImage: [...images.values()],
      });
    },
    sink,
  };
}

type Step =
  | readonly ['mkdir' | 'mkdirp' | 'write' | 'rm' | 'rmdir' | 'rmr', string]
  | readonly ['symlink' | 'rename', string, string];

/** Each sequence: no call through a link (a store refuses one), relative link targets. */
const SEQUENCES: Record<string, readonly Step[]> = {
  'a link at an occupied name': [
    ['mkdirp', '/a/b/c'],
    ['write', '/a/b/c/f'],
    ['symlink', 't', '/a'],
    ['symlink', 't', '/a/b'],
    ['write', '/a/f'],
    ['symlink', 't', '/a/f'],
  ],
  "a link renamed onto a directory's name": [
    ['mkdirp', '/d/sub/k'],
    ['mkdir', '/e'],
    ['symlink', 'd', '/l'],
    ['rename', '/l', '/d'],
    ['rename', '/l', '/e'],
    ['rename', '/l', '/d/sub'],
  ],
  "a directory renamed onto a link's name": [
    ['mkdirp', '/d/sub/k'],
    ['symlink', 'd', '/l'],
    ['symlink', 'x', '/d/l2'],
    ['rename', '/d', '/l'],
    ['rename', '/d/sub', '/l'],
    ['rename', '/d/sub', '/d/l2'],
  ],
  'a moved tree whose ancestor then becomes a link': [
    ['mkdirp', '/p/q'],
    ['mkdirp', '/src/k/m'],
    ['write', '/src/k/m/f'],
    ['rename', '/src', '/p/q/src'],
    ['rename', '/p', '/p2'],
    ['symlink', 'p2', '/p'],
    ['rename', '/p2/q', '/q'],
    ['symlink', 'q', '/p2/q'],
  ],
  'an ancestor removed, then made a link': [
    ['mkdirp', '/r/s/t'],
    ['write', '/r/s/t/f'],
    ['rmr', '/r'],
    ['symlink', 'x', '/r'],
    ['mkdirp', '/v/w'],
    ['rmdir', '/v/w'],
    ['symlink', 'r', '/v/w'],
  ],
  'an ancestor removed, then made a file': [
    ['mkdirp', '/r/s/t'],
    ['write', '/r/s/t/f'],
    ['rmr', '/r'],
    ['write', '/r'],
    ['mkdir', '/r/s'],
    ['write', '/r/s'],
    ['mkdirp', '/g/h'],
    ['rename', '/r', '/g/h'],
    ['rename', '/r', '/g'],
  ],
  'a link removed, then made a directory': [
    ['symlink', 'x', '/n'],
    ['rm', '/n'],
    ['mkdirp', '/n/o/p'],
    ['symlink', 'n', '/n2'],
    ['rename', '/n', '/n2'],
    ['rm', '/n2'],
    ['rename', '/n', '/n2'],
  ],
};

/** A step's second name (a link's path, a rename's destination). */
const to = (step: Step): string => (step.length === 3 ? step[2] : '');

/** What a call answers: `ok` or the error's code. */
const answer = (fn: () => unknown): string => {
  try {
    fn();
    return 'ok';
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
};

function runStore(fs: FsSync, step: Step): string {
  const [op, a] = step;
  return answer(() => {
    if (op === 'mkdir') fs.mkdirSync(a, {});
    else if (op === 'mkdirp') fs.mkdirSync(a, { recursive: true });
    else if (op === 'write') fs.writeFileSync(a, new Uint8Array([1]));
    else if (op === 'rm' || op === 'rmdir') fs.rmSync(a, {});
    else if (op === 'rmr') fs.rmSync(a, { recursive: true, force: true });
    else if (op === 'symlink') fs.symlinkSync(a, to(step));
    else fs.renameSync(a, to(step));
  });
}

function runReal(dir: string, step: Step): string {
  const [op, a] = step;
  const at = (p: string) => join(dir, p);
  return answer(() => {
    if (op === 'mkdir') node.mkdirSync(at(a));
    else if (op === 'mkdirp') node.mkdirSync(at(a), { recursive: true });
    else if (op === 'write') node.writeFileSync(at(a), new Uint8Array([1]));
    else if (op === 'rm') node.unlinkSync(at(a));
    else if (op === 'rmdir') node.rmdirSync(at(a));
    else if (op === 'rmr') node.rmSync(at(a), { recursive: true, force: true });
    else if (op === 'symlink') node.symlinkSync(a, at(to(step)));
    else node.renameSync(at(a), at(to(step)));
  });
}

/** Every name a sequence wrote, and two levels below each. */
function probes(steps: readonly Step[]): string[] {
  const names = new Set<string>();
  for (const step of steps)
    for (const p of step.slice(1) as string[])
      if (p.startsWith('/')) for (const q of [p, `${p}/x`, `${p}/x/y`]) names.add(q);
  return [...names].sort();
}

/** The real file system: every directory above `path` is one, not a link. */
function realWalkHolds(dir: string, path: string): boolean {
  for (let at = dirnameNormalized(path); at !== '/'; at = dirnameNormalized(at)) {
    try {
      if (!node.lstatSync(join(dir, at)).isDirectory()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The store's proofs for `path`'s directory, as the view takes them: `stat`, `lstat`. */
function storeProof(fs: FsSync, path: string): boolean[] {
  return [fs.statSync, fs.lstatSync].map((call) => {
    try {
      return call.call(fs, dirnameNormalized(path)).isDirectory;
    } catch {
      return false;
    }
  });
}

let real: string;
beforeEach(() => {
  vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  real = node.mkdtempSync(join(tmpdir(), 'links-direct-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  node.rmSync(real, { recursive: true, force: true });
});

describe("a store's directory proof holds exactly when the real walk does", () => {
  for (const [name, steps] of Object.entries(SEQUENCES)) {
    it(name, async () => {
      const disk = replicaDisk();
      const opfs = disk.open();
      const memory = new MemoryFsSync();
      const answers = steps.map((step) => ({
        step: step.join(' '),
        real: runReal(real, step),
        opfs: runStore(opfs, step),
        memory: runStore(memory, step),
      }));
      // The same calls, the same answers: the stores reach the state the real one does.
      for (const row of answers)
        expect(row, row.step).toEqual({ ...row, opfs: row.real, memory: row.real });
      await opfs.flush();
      const stores: [string, FsSync][] = [
        ['opfs', opfs],
        ['opfs reopened', disk.reopen()],
        ['memory', memory],
      ];
      for (const path of probes(steps)) {
        const holds = realWalkHolds(real, path);
        for (const [store, fs] of stores)
          expect(storeProof(fs, path), `${store} ${path}`).toEqual([holds, holds]);
      }
    });
  }
});

describe('a replica record under a link or a file is refused on reopen', () => {
  const dir = (path: string): ReplicaRecord => ({
    kind: 'dir',
    path,
    atime: 0,
    mtime: 0,
    mode: 0o755,
  });
  const link = (path: string): ReplicaRecord => ({
    kind: 'link',
    path,
    atime: 0,
    mtime: 0,
    target: 'x',
  });
  const file = (path: string): ReplicaRecord => ({
    kind: 'file',
    path,
    atime: 0,
    mtime: 0,
    mode: 0o644,
    bytes: new Uint8Array([1]),
  });
  const replay = (records: readonly ReplicaRecord[]) => () =>
    applyReplicaRecords(
      emptyReplicaEntries(),
      records.map((record) => ({ record, location: null })),
    );
  it.each([
    ['a directory under a link', [link('/a'), dir('/a/b')]],
    ['a file under a file', [file('/f'), file('/f/x')]],
    [
      'a link replacing a directory with children, not deleted',
      [dir('/a'), dir('/a/b'), link('/a')],
    ],
  ])('%s', (_name, records) => {
    expect(replay(records)).toThrow(ReplicaCorruptionError);
  });
  it('a directory deleted, then a link at its name: its children are gone with it', () => {
    const entries = emptyReplicaEntries();
    const records = [dir('/a'), dir('/a/b'), { kind: 'delete', path: '/a' } as const, link('/a')];
    applyReplicaRecords(
      entries,
      records.map((record) => ({ record, location: null })),
    );
    expect([...entries.keys()].sort()).toEqual(['/', '/a']);
  });
});
