/**
 * Flush progress over replica batches (ADR-0359, ADR-0486 §4): a batch is one commit, so one
 * snapshot per committed batch, counting what the disk really holds. A failed or watchdog-released
 * batch never advances `persisted`, a late success included; the ops queued behind a batch start
 * once, in one next batch. The OPFS native side is the absent browser API: a sink keeping what
 * each commit wrote. A batch waits out its gather (ADR-0643) unless a barrier is due: `start`
 * fences without waiting, so the batch is in flight at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlushProgressSnapshot, PersistOperation } from './opfs-drain-scheduler.ts';
import type { ReplicaPersistence, ReplicaRecord } from './opfs-replica-types.ts';
import { OpfsFsSync, type PairedAsyncSurface } from './opfs-sync.ts';

function root(): FileSystemDirectoryHandle {
  const refuse = () => Promise.reject(new Error('no native handle in this test'));
  return {
    kind: 'directory',
    name: '',
    isSameEntry: () => Promise.resolve(false),
    getFileHandle: refuse,
    getDirectoryHandle: refuse,
    removeEntry: refuse,
    resolve: () => Promise.resolve([]),
    entries: () => {
      throw new Error('no native handle in this test');
    },
  } as unknown as FileSystemDirectoryHandle;
}

interface Commit {
  readonly paths: readonly string[];
  open(): void;
  fail(error: Error): void;
}

/** Each commit waits for its test to open or fail it; an opened one lands its records on `disk`. */
function replicaStore(ioReportTimeoutMs?: number) {
  const disk = new Set<string>();
  const commits: Commit[] = [];
  const sink: ReplicaPersistence = {
    assertWritable: () => {},
    commit: (_ops: readonly PersistOperation[], records: readonly ReplicaRecord[]) =>
      new Promise((resolve, reject) => {
        commits.push({
          // The files a batch writes; `/` rides along as their parent's record.
          paths: records.map((record) => record.path).filter((path) => path !== '/'),
          open: () => {
            for (const record of records) if (record.path !== '/') disk.add(record.path);
            resolve({ base: false });
          },
          fail: reject,
        });
      }),
    closeAfter: () => {},
  };
  const surface: PairedAsyncSurface = {
    readFile: () => Promise.reject(new Error('replica reads its image')),
    writeFile: () => Promise.reject(new Error('replica writes its image')),
    rm: () => Promise.reject(new Error('replica writes its image')),
  };
  const fs = new OpfsFsSync(root(), surface, { replica: sink, ioReportTimeoutMs });
  return { fs, disk, commits };
}

/** The drain moves on promises and zero-delay turns only: 50 turns are past any of its steps. */
async function turns(): Promise<void> {
  for (let turn = 0; turn < 50; turn++) await new Promise((r) => setTimeout(r, 0));
}

/** A barrier admits what was written at once (ADR-0643); the test keeps the batch in flight. */
const start = (fs: OpfsFsSync) => void fs.fence();

const write = (fs: OpfsFsSync, ...names: string[]) => {
  for (const name of names) fs.writeFileSync(`/${name}`, new Uint8Array([1]));
};

describe('OpfsFsSync flush progress over replica batches', () => {
  beforeEach(() => vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true));
  afterEach(() => vi.restoreAllMocks());

  it('one native snapshot per committed batch; the ops queued behind a batch start once, together', async () => {
    const { fs, disk, commits } = replicaStore();
    write(fs, 'a', 'b', 'c');
    start(fs);
    await turns();
    write(fs, 'd', 'e');
    const snapshots: (FlushProgressSnapshot & { readonly onDisk: number })[] = [];
    const flushed = fs.flush({
      onProgress: (snapshot) => snapshots.push({ ...snapshot, onDisk: disk.size }),
    });
    await turns();
    expect(commits.map((commit) => commit.paths)).toEqual([['/a', '/b', '/c']]);
    commits[0]?.open();
    await turns();
    expect(commits.map((commit) => commit.paths)).toEqual([
      ['/a', '/b', '/c'],
      ['/d', '/e'],
    ]);
    expect(snapshots).toEqual([{ persisted: 3, total: 5, onDisk: 3 }]);
    commits[1]?.open();
    expect((await flushed).total).toBe(0);
    expect(snapshots).toEqual([
      { persisted: 3, total: 5, onDisk: 3 },
      { persisted: 5, total: 5, onDisk: 5 },
    ]);
    expect(commits).toHaveLength(2);
  });

  it('a failed batch advances nothing: no count past what was committed, no final count', async () => {
    const { fs, commits } = replicaStore();
    write(fs, 'a', 'b');
    start(fs);
    await turns();
    write(fs, 'c', 'd', 'e');
    const snapshots: FlushProgressSnapshot[] = [];
    const flushed = fs.flush({ onProgress: (snapshot) => snapshots.push(snapshot) });
    await turns();
    commits[0]?.open();
    await turns();
    commits[1]?.fail(new Error('QuotaExceededError'));
    const report = await flushed;
    expect(report.total).toBeGreaterThan(0);
    expect(snapshots).toEqual([{ persisted: 2, total: 5 }]);
    expect(commits).toHaveLength(2);
  });

  it('a watchdog-released batch: its late success mints no count; the next batch starts once, after it', async () => {
    const { fs, disk, commits } = replicaStore(1);
    write(fs, 'a', 'b');
    const snapshots: FlushProgressSnapshot[] = [];
    const report = await fs.flush({ onProgress: (snapshot) => snapshots.push(snapshot) });
    expect(report.total).toBe(2);
    write(fs, 'c');
    start(fs);
    await turns();
    expect(commits).toHaveLength(1);
    commits[0]?.open();
    await turns();
    expect(disk.size).toBe(2);
    expect(snapshots).toEqual([]);
    expect(commits.map((commit) => commit.paths)).toEqual([['/a', '/b'], ['/c']]);
    commits[1]?.open();
    await turns();
    expect(disk.size).toBe(3);
    expect(snapshots).toEqual([]);
    expect(commits).toHaveLength(2);
  });
});
