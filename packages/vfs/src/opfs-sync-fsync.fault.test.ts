/**
 * `OpfsFsSync.syncFile` (fsync). `files` layout (a write-through per op, `PairedAsyncSurface`; no order across
 * files): it never reports success before the bytes are in the store's persistence — it waits for every op before
 * it, and a failed drain for the file (or a directory above it) is `EIO` (ADR-0576 correction 2026-12-09).
 * `replica` layout (one atomic commit at a time, ADR-0425): a sync request joins the spaced batch (ADR-0682) — it
 * answers in the call, the ops before it go in the batch the spacing admits (an install hold notwithstanding), and a
 * failed save of the file or a directory above it is `EIO` at the next request. The OPFS native side is the absent
 * browser API: here a sink that keeps what was persisted, the "disk" a reload starts from. Replica rows run on the
 * supplied clock (fake `setTimeout`/`performance` through the drain's `timers` seam) for the documented 100 ms.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersistOperation } from './opfs-drain-scheduler.ts';
import type { ReplicaImage, ReplicaPersistence, ReplicaRecord } from './opfs-replica-types.ts';
import { OpfsFsSync, type PairedAsyncSurface } from './opfs-sync.ts';

/** The realm's clock, read through a preload in place before the drain's default timers bind it at
 * load (ADR-0643): each reading passes through; the last one before a commit is its admission. */
const clock = vi.hoisted(() => {
  const real = performance.now;
  const clock = { read: 0 };
  performance.now = function (this: Performance) {
    clock.read = real.call(this);
    return clock.read;
  };
  return clock;
});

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

interface Gate {
  readonly promise: Promise<void>;
  open(): void;
  fail(error: Error): void;
}
function gate(): Gate {
  let open!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    open = res;
    fail = rej;
  });
  return { promise, open, fail };
}

/** `files` layout: each write-through lands in `disk` when its gate opens (or fails). */
function filesDisk() {
  const disk = new Map<string, number[]>();
  const gates: Gate[] = [];
  const surface: PairedAsyncSurface = {
    readFile: (path) => Promise.resolve(Uint8Array.from(disk.get(path) ?? [])),
    writeFile: async (path, data) => {
      const g = gate();
      gates.push(g);
      const bytes = Array.from(data);
      await g.promise;
      disk.set(path, bytes);
    },
    rm: () => Promise.resolve(),
  };
  return { disk, gates, surface };
}

/** `replica` layout: each committed batch's images land in `disk`; a commit waits for its gate. */
function replicaDisk(admission = () => performance.now()) {
  const disk = new Map<string, ReplicaImage>();
  const gates: Gate[] = [];
  const commits: string[][] = [];
  /** Each commit's segment header paths. */
  const heads: string[][] = [];
  /** Each commit's admission. */
  const admitted: number[] = [];
  const sink: ReplicaPersistence = {
    assertWritable: () => {},
    commit: async (ops: readonly PersistOperation[], records: readonly ReplicaRecord[]) => {
      const g = gate();
      gates.push(g);
      admitted.push(admission());
      heads.push([...new Set(ops.flatMap((op) => op.paths))]);
      commits.push(records.map((r) => r.path));
      await g.promise;
      for (const r of records) {
        if (r.kind === 'delete') disk.delete(r.path);
        else disk.set(r.path, r);
      }
      return { base: false };
    },
    closeAfter: () => {},
  };
  const surface: PairedAsyncSurface = {
    readFile: () => Promise.reject(new Error('replica reads its image')),
    writeFile: () => Promise.reject(new Error('replica writes its image')),
    rm: () => Promise.reject(new Error('replica writes its image')),
  };
  return { disk, gates, commits, heads, admitted, sink, surface };
}

/** The `i`-th persist's gate, once that persist started. */
async function nth(gates: Gate[], i: number): Promise<Gate> {
  for (let turn = 0; gates[i] === undefined; turn++) {
    if (turn > 200) throw new Error(`persist ${i} never started`);
    await new Promise((r) => setTimeout(r, 0));
  }
  return gates[i] as Gate;
}

const states = new WeakMap<Promise<unknown>, { value: string }>();
/**
 * `p`'s state once the store ran out of work it can do without a gate: the drain moves on promises and zero-delay
 * turns only (its one timer is the 30 s report timeout), so 50 zero-delay turns are past it, on any machine.
 */
async function settled(p: Promise<unknown> | undefined): Promise<string> {
  // The files layout always answers later: an answer in the call is not its wait.
  if (p === undefined) return 'answered undefined';
  let state = states.get(p);
  if (state === undefined) {
    const s = { value: 'pending' };
    p.then(
      () => {
        s.value = 'resolved';
      },
      (e: { code?: string; message?: string }) => {
        s.value = `rejected ${e.code} ${e.message}`;
      },
    );
    states.set(p, s);
    state = s;
  }
  for (let turn = 0; turn < 50 && state.value === 'pending'; turn++)
    await new Promise((r) => setTimeout(r, 0));
  return state.value;
}

describe('OpfsFsSync.syncFile, files layout', () => {
  beforeEach(() => vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true));
  afterEach(() => vi.restoreAllMocks());

  it('waits for the write-through; after it resolves the disk holds the bytes', async () => {
    const { disk, gates, surface } = filesDisk();
    const fs = new OpfsFsSync(root(), surface);
    fs.writeFileSync('/f', new Uint8Array([1, 2]));
    fs.writeFileRangeSync('/f', new Uint8Array([3]), null);
    const sync = fs.syncFile('/f');
    expect(await settled(sync)).toBe('pending');
    for (let i = 0; (await settled(sync)) === 'pending'; i++) (await nth(gates, i)).open();
    expect(await settled(sync)).toBe('resolved');
    expect(disk.get('/f')).toEqual([1, 2, 3]);
  });

  it('a failed write-through of the file is EIO; a later persisted write heals it', async () => {
    const { gates, surface } = filesDisk();
    const fs = new OpfsFsSync(root(), surface);
    fs.writeFileSync('/f', new Uint8Array([1]));
    const sync = fs.syncFile('/f');
    (await nth(gates, 0)).fail(new Error('QuotaExceededError'));
    expect(await settled(sync)).toBe("rejected EIO EIO: i/o error, fsync '/f'");
    fs.writeFileRangeSync('/f', new Uint8Array([2]), null);
    const again = fs.syncFile('/f');
    (await nth(gates, 1)).open();
    expect(await settled(again)).toBe('resolved');
  });

  it('a failure of another file is not this file’s', async () => {
    const { gates, surface } = filesDisk();
    const fs = new OpfsFsSync(root(), surface);
    fs.writeFileSync('/a', new Uint8Array([1]));
    fs.writeFileSync('/b', new Uint8Array([2]));
    const sync = fs.syncFile('/b');
    (await nth(gates, 0)).fail(new Error('QuotaExceededError'));
    (await nth(gates, 1)).open();
    expect(await settled(sync)).toBe('resolved');
  });

  it('writes after the fsync are not waited for', async () => {
    const { gates, surface } = filesDisk();
    const fs = new OpfsFsSync(root(), surface);
    fs.writeFileSync('/f', new Uint8Array([1]));
    const sync = fs.syncFile('/f');
    fs.writeFileRangeSync('/f', new Uint8Array([2]), null);
    (await nth(gates, 0)).open();
    expect(await settled(sync)).toBe('resolved');
  });
});

const REPLICA_GATHER_MS = 100;

/** A replica drain on the supplied clock, with the batch of `/seed` admitted at the returned time and landed. */
async function spacedReplica() {
  const disk = replicaDisk();
  const fs = new OpfsFsSync(root(), disk.surface, {
    replica: disk.sink,
    timers: {
      now: () => performance.now(),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    },
  });
  const t0 = performance.now();
  fs.writeFileSync('/seed', new Uint8Array([0]));
  await vi.advanceTimersByTimeAsync(0);
  disk.gates[0]?.open();
  await vi.advanceTimersByTimeAsync(0);
  expect(disk.commits).toEqual([['/', '/seed']]);
  return { ...disk, fs, t0 };
}

const reloadFrom = (disk: ReadonlyMap<string, ReplicaImage>, surface: PairedAsyncSurface) =>
  new OpfsFsSync(root(), surface, {
    replica: replicaDisk().sink,
    initialImage: [...disk.values()],
  });

const codeOf = (run: () => unknown): string => {
  try {
    return `answered ${String(run())}`;
  } catch (error) {
    return `threw ${(error as { code?: string }).code} ${(error as Error).message}`;
  }
};

describe('OpfsFsSync.syncFile, replica layout: a sync request joins the spaced batch', () => {
  beforeEach(() => {
    vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it(`answers in the call; what was written before it goes in the batch admitted ${REPLICA_GATHER_MS} ms after the last admission, and a reload from that commit reads it`, async () => {
    const { disk, gates, commits, surface, fs, t0 } = await spacedReplica();
    await vi.advanceTimersByTimeAsync(10);
    fs.writeFileSync('/f', new Uint8Array([1, 2]));
    fs.writeFileRangeSync('/f', new Uint8Array([3]), null);
    expect(codeOf(() => fs.syncFile('/f'))).toBe('answered undefined');
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS - 11);
    expect(commits).toHaveLength(1); // the request commits nothing by itself
    expect(performance.now() - t0).toBe(REPLICA_GATHER_MS - 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(commits).toEqual([
      ['/', '/seed'],
      ['/', '/f'],
    ]);
    // Killed before that commit lands: the state before the batch, never a part of it.
    expect(reloadFrom(disk, surface).existsSync('/f')).toBe(false);
    gates[1]?.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(Array.from(reloadFrom(disk, surface).readFileBytesSync('/f'))).toEqual([1, 2, 3]);
  });

  it('under an install hold the ops before it still go at the spacing: the batch is the tree so far, then the hold resumes', async () => {
    const { commits, gates, fs, t0 } = await spacedReplica();
    const release = fs.holdSaving();
    fs.mkdirSync('/tree');
    fs.writeFileSync('/tree/a', new Uint8Array([1]));
    await vi.advanceTimersByTimeAsync(10 * REPLICA_GATHER_MS);
    expect(commits).toHaveLength(1); // held: neither the spacing nor the caps admit
    fs.writeFileSync('/tree/b', new Uint8Array([2]));
    fs.writeFileSync('/synced', new Uint8Array([3]));
    fs.syncFile('/synced');
    // Past the spacing since the last admission: due at the next turn, as a barrier makes them due.
    await vi.advanceTimersByTimeAsync(0);
    expect(commits).toEqual([
      ['/', '/seed'],
      ['/', '/tree', '/synced', '/tree/a', '/tree/b'],
    ]);
    const lifted = performance.now() - t0;
    gates[1]?.open();
    await vi.advanceTimersByTimeAsync(0);
    // Inside the spacing: the next request's ops wait exactly until 100 ms after that admission.
    fs.writeFileSync('/tree/c', new Uint8Array([4]));
    await vi.advanceTimersByTimeAsync(10 * REPLICA_GATHER_MS);
    expect(commits).toHaveLength(2); // held again: the request covered only the ops before it
    fs.writeFileSync('/late', new Uint8Array([5]));
    fs.syncFile('/late');
    await vi.advanceTimersByTimeAsync(0);
    expect(commits.at(-1)).toEqual(['/', '/late', '/tree', '/tree/c']);
    gates[2]?.open();
    await vi.advanceTimersByTimeAsync(0);
    const at = performance.now();
    fs.writeFileSync('/tree/d', new Uint8Array([6]));
    fs.syncFile('/tree/d');
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS - 1);
    expect(commits).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(commits.at(-1)).toEqual(['/', '/tree', '/tree/d']);
    expect(performance.now() - at).toBe(REPLICA_GATHER_MS);
    expect(lifted).toBeGreaterThanOrEqual(10 * REPLICA_GATHER_MS);
    release();
  });

  it('a batch that fails after the request answered: while it is unsaved a request waits for the drain before it — EIO for the file or one under a failed directory, another file resolves; the next batch carries the failed paths again, and its landing heals them', async () => {
    const { commits, disk, gates, fs } = await spacedReplica();
    fs.mkdirSync('/d');
    fs.writeFileSync('/d/f', new Uint8Array([1]));
    expect(codeOf(() => fs.syncFile('/d/f'))).toBe('answered undefined');
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    expect(commits).toHaveLength(2);
    gates[1]?.fail(new Error('QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(0);
    // Nothing before it is left to save: the failure stands.
    await expect(fs.syncFile('/d/f')).rejects.toMatchObject({ code: 'EIO' });
    fs.writeFileSync('/d/g', new Uint8Array([2]));
    const under = fs.syncFile('/d/g');
    // A barrier: at once. The program went on past its sync: /d/g never lands without /d/f.
    expect(commits[2]).toEqual(['/', '/d', '/d/f', '/d/g']);
    gates[2]?.fail(new Error('QuotaExceededError'));
    await expect(under).rejects.toMatchObject({ code: 'EIO' });
    fs.writeFileSync('/other', new Uint8Array([3]));
    const other = fs.syncFile('/other');
    expect(commits[3]).toEqual(['/', '/d', '/d/f', '/d/g', '/other']);
    gates[3]?.open();
    await expect(other).resolves.toBeUndefined();
    expect(Array.from((disk.get('/d/f') as { bytes: Uint8Array }).bytes)).toEqual([1]);
    expect(codeOf(() => fs.syncFile('/d/f'))).toBe('answered undefined');
  });

  it('a caller that cannot wait (a realm’s own fsyncSync), after a failed save: EIO in the call for the file or one under a failed directory; another file is answered and goes in the next batch with the failed paths', async () => {
    const { commits, gates, fs } = await spacedReplica();
    fs.mkdirSync('/d');
    fs.writeFileSync('/d/f', new Uint8Array([1]));
    fs.syncFile('/d/f', true);
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    gates[1]?.fail(new Error('QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(0);
    expect(codeOf(() => fs.syncFile('/d/f', true))).toBe("threw EIO EIO: i/o error, fsync '/d/f'");
    fs.writeFileSync('/d/g', new Uint8Array([2]));
    expect(codeOf(() => fs.syncFile('/d/g', true))).toBe("threw EIO EIO: i/o error, fsync '/d/g'");
    fs.writeFileSync('/other', new Uint8Array([3]));
    expect(codeOf(() => fs.syncFile('/other', true))).toBe('answered undefined');
    // After one refusal: twice the spacing.
    await vi.advanceTimersByTimeAsync(2 * REPLICA_GATHER_MS - 1);
    expect(commits).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(commits[2]).toEqual(['/', '/d', '/d/f', '/d/g', '/other']);
  });

  it('a directory whose entry was not saved, its time set beside it: EIO in both forms until the entry is saved; one above it is answered', async () => {
    const { disk, gates, fs } = await spacedReplica();
    fs.mkdirSync('/a/d', { recursive: true });
    const saved = fs.flush();
    gates[1]?.open();
    await saved;
    fs.writeFileSync('/a/d/new', new Uint8Array([1]));
    fs.utimes('/a/d', 1000, 2000);
    const refused = fs.flush();
    gates[2]?.fail(new Error('QuotaExceededError'));
    await refused;
    expect(codeOf(() => fs.syncFile('/a', true))).toBe('answered undefined');
    expect(codeOf(() => fs.syncFile('/a/d', true))).toBe("threw EIO EIO: i/o error, fsync '/a/d'");
    await expect(fs.syncFile('/a/d')).rejects.toMatchObject({ code: 'EIO' });
    fs.writeFileSync('/a/d/new', new Uint8Array([1]));
    const landed = fs.flush();
    gates[3]?.open();
    await landed;
    expect(disk.get('/a/d')).toMatchObject({ atime: 1000, mtime: 2000 });
    expect(codeOf(() => fs.syncFile('/a/d'))).toBe('answered undefined');
  });

  it('a caller that cannot wait, under an install hold: the rewrite that heals a failed file is EIO in the call and still goes at the spacing, the hold notwithstanding', async () => {
    const { commits, gates, fs } = await spacedReplica();
    fs.writeFileSync('/f', new Uint8Array([1]));
    fs.syncFile('/f', true);
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    gates[1]?.fail(new Error('QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(0);
    const release = fs.holdSaving();
    fs.writeFileSync('/f', new Uint8Array([2]));
    // The request goes first: the answer is the failure the store still holds.
    expect(codeOf(() => fs.syncFile('/f', true))).toBe("threw EIO EIO: i/o error, fsync '/f'");
    await vi.advanceTimersByTimeAsync(2 * REPLICA_GATHER_MS - 1);
    expect(commits).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(commits[2]).toEqual(['/', '/f']);
    release();
  });

  it('a carry ends with the landing that saves what was lost: a later write timed out behind that commit and then refused is not carried, and the next small batch goes alone', async () => {
    const disk = replicaDisk();
    const { commits, gates } = disk;
    const fs = new OpfsFsSync(root(), disk.surface, {
      replica: disk.sink,
      ioReportTimeoutMs: 1000,
      timers: {
        now: () => performance.now(),
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
      },
    });
    fs.writeFileSync('/seed', new Uint8Array([0]));
    await vi.advanceTimersByTimeAsync(0);
    gates[0]?.open();
    await vi.advanceTimersByTimeAsync(0);
    fs.writeFileSync('/f', new Uint8Array([1]));
    fs.syncFile('/f');
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    gates[1]?.fail(new Error('QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(0);
    fs.writeFileSync('/f', new Uint8Array([2]));
    await vi.advanceTimersByTimeAsync(2 * REPLICA_GATHER_MS);
    expect(commits).toHaveLength(3); // carries /f, and hangs
    fs.writeFileSync('/f', new Uint8Array([3])); // no sync: behind it, reported timed out
    await vi.advanceTimersByTimeAsync(1000);
    gates[2]?.open();
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    expect(commits).toHaveLength(4);
    gates[3]?.fail(new Error('QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(0);
    fs.writeFileSync('/z', new Uint8Array([4]));
    await vi.advanceTimersByTimeAsync(2 * REPLICA_GATHER_MS);
    expect(commits[4]).toEqual(['/', '/z']);
  });

  it('a failed tree removed before the next batch: that batch deletes its root, and its header lists the root, not each path the failure left', async () => {
    const { commits, heads, gates, fs } = await spacedReplica();
    fs.mkdirSync('/tree');
    for (let i = 0; i < 64; i++) fs.writeFileSync(`/tree/f${i}`, new Uint8Array([i]));
    expect(codeOf(() => fs.syncFile('/tree/f0'))).toBe('answered undefined');
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    gates[1]?.fail(new Error('QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(0);
    fs.rmSync('/tree', { recursive: true });
    void fs.flush();
    expect(commits[2]).toEqual(['/tree', '/']);
    expect(heads[2]).toEqual(['/tree']);
  });

  it('a directory removed and made again, both saves refused: the next batch deletes it on the disk before its image, so what it held there does not come back', async () => {
    const { commits, gates, fs } = await spacedReplica();
    fs.mkdirSync('/e');
    fs.writeFileSync('/e/old', new Uint8Array([1]));
    void fs.flush();
    gates[1]?.open();
    await vi.advanceTimersByTimeAsync(0);
    fs.rmSync('/e', { recursive: true });
    fs.syncFile('/e');
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    gates[2]?.fail(new Error('QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(0);
    fs.mkdirSync('/e');
    void fs.flush();
    gates[3]?.fail(new Error('QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(0);
    fs.writeFileSync('/z', new Uint8Array([2]));
    void fs.flush();
    expect(commits[4]).toEqual(['/e', '/', '/e', '/z']);
  });

  it(`a refusing disk: after k refused commits in a row the next spaced one waits min(${REPLICA_GATHER_MS} · 2^k, 3200) ms from the last; a barrier goes at once; a landing resets the spacing`, async () => {
    const { admitted, commits, gates, fs } = await spacedReplica();
    fs.writeFileSync('/a', new Uint8Array([1]));
    fs.syncFile('/a');
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    expect(commits).toHaveLength(2);
    for (const [k, wait] of [200, 400, 800, 1600, 3200, 3200].entries()) {
      gates[1 + k]?.fail(new Error('QuotaExceededError'));
      await vi.advanceTimersByTimeAsync(0);
      const refused = performance.now();
      fs.writeFileSync('/a', new Uint8Array([k]));
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(commits).toHaveLength(2 + k);
      await vi.advanceTimersByTimeAsync(1);
      expect(commits).toHaveLength(3 + k);
      expect((admitted.at(-1) ?? 0) - refused).toBe(wait);
    }
    gates[7]?.fail(new Error('QuotaExceededError'));
    await vi.advanceTimersByTimeAsync(0);
    fs.writeFileSync('/b', new Uint8Array([2]));
    const report = fs.flush();
    expect(commits).toHaveLength(9);
    gates[8]?.open();
    expect((await report).total).toBe(0);
    const landed = performance.now();
    fs.writeFileSync('/c', new Uint8Array([3]));
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    expect(commits).toHaveLength(10);
    expect((admitted.at(-1) ?? 0) - landed).toBe(REPLICA_GATHER_MS);
  });
});

/** Real clock: `cond` within `ms` (≥ 10× the 100 ms spacing it waits on). */
async function within(cond: () => boolean, ms = 20 * REPLICA_GATHER_MS): Promise<boolean> {
  const end = performance.now() + ms;
  while (!cond() && performance.now() < end) await new Promise((r) => setTimeout(r, 5));
  return cond();
}

describe('OpfsFsSync.syncFile, replica layout, on the real clock', () => {
  beforeEach(() => vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true));
  afterEach(() => vi.restoreAllMocks());

  const replica = () => {
    // The drain's default timers, as shipped.
    const disk = replicaDisk(() => clock.read);
    return { ...disk, fs: new OpfsFsSync(root(), disk.surface, { replica: disk.sink }) };
  };

  it('a request commits nothing by itself; a failed batch of the file is EIO at the next one', async () => {
    const { commits, gates, fs } = replica();
    fs.writeFileSync('/f', new Uint8Array([1]));
    expect(codeOf(() => fs.syncFile('/f'))).toBe('answered undefined');
    expect(commits).toHaveLength(0); // no commit in the call
    expect(await within(() => commits.length === 1)).toBe(true);
    gates[0]?.fail(new Error('QuotaExceededError'));
    await settled(Promise.resolve());
    await expect(fs.syncFile('/f')).rejects.toMatchObject({ code: 'EIO' });
  });

  it('a request while a commit is in flight under an install hold: its ops go once that commit lands', async () => {
    const { commits, gates, fs } = replica();
    const release = fs.holdSaving();
    fs.writeFileSync('/tree-a', new Uint8Array([1]));
    void fs.flush();
    expect(commits).toEqual([['/', '/tree-a']]);
    fs.writeFileSync('/synced', new Uint8Array([2]));
    fs.syncFile('/synced');
    gates[0]?.open();
    expect(await within(() => commits.length === 2)).toBe(true);
    expect(commits[1]).toEqual(['/', '/synced']);
    release();
  });

  it('two batches refused in a row: the next carries both again, never the later writes alone', async () => {
    const { commits, gates, fs } = replica();
    fs.writeFileSync('/a', new Uint8Array([1]));
    fs.syncFile('/a');
    expect(await within(() => commits.length === 1)).toBe(true);
    gates[0]?.fail(new Error('QuotaExceededError'));
    await settled(Promise.resolve());
    fs.writeFileSync('/b', new Uint8Array([2]));
    void fs.flush();
    expect(commits[1]).toEqual(['/', '/a', '/b']);
    gates[1]?.fail(new Error('QuotaExceededError'));
    await settled(Promise.resolve());
    fs.writeFileSync('/c', new Uint8Array([3]));
    const report = fs.flush();
    expect(commits[2]).toEqual(['/', '/a', '/b', '/c']);
    gates[2]?.open();
    expect((await report).total).toBe(0);
    // Landed: what follows goes alone.
    fs.writeFileSync('/d', new Uint8Array([4]));
    void fs.flush();
    expect(commits[3]).toEqual(['/', '/d']);
  });

  it('under an install hold with no commit in flight, a request admits the ops before it', async () => {
    const { commits, fs } = replica();
    const release = fs.holdSaving();
    fs.writeFileSync('/held', new Uint8Array([1]));
    fs.syncFile('/held');
    expect(await within(() => commits.length === 1)).toBe(true);
    release();
  });

  it(`a request after an admission waits out its ${REPLICA_GATHER_MS} ms; a hold after a landed request holds again`, async () => {
    const { admitted, commits, gates, fs } = replica();
    fs.writeFileSync('/a', new Uint8Array([1]));
    fs.syncFile('/a');
    expect(await within(() => commits.length === 1)).toBe(true);
    gates[0]?.open();
    fs.writeFileSync('/b', new Uint8Array([2]));
    fs.syncFile('/b');
    expect(await within(() => commits.length === 2)).toBe(true);
    expect((admitted[1] ?? 0) - (admitted[0] ?? 0)).toBeGreaterThanOrEqual(REPLICA_GATHER_MS);
    gates[1]?.open();
    const release = fs.holdSaving();
    fs.writeFileSync('/c', new Uint8Array([3]));
    expect(await within(() => commits.length === 3, 5 * REPLICA_GATHER_MS)).toBe(false);
    release();
  });

  it('a rewrite after a failed save, under an install hold: the request waits for the drain before it, which saves the rewrite at once and heals it', async () => {
    const { commits, gates, fs } = replica();
    fs.writeFileSync('/f', new Uint8Array([1]));
    fs.syncFile('/f');
    expect(await within(() => commits.length === 1)).toBe(true);
    gates[0]?.fail(new Error('QuotaExceededError'));
    await settled(Promise.resolve());
    const release = fs.holdSaving();
    fs.writeFileSync('/f', new Uint8Array([2]));
    const sync = fs.syncFile('/f');
    expect(commits).toHaveLength(2); // a barrier: the hold notwithstanding
    gates[1]?.open();
    await expect(sync).resolves.toBeUndefined();
    expect(codeOf(() => fs.syncFile('/f'))).toBe('answered undefined');
    release();
  });

  it('a refusing disk on the real clock: each refused commit doubles the wait of the next spaced one, to 3200 ms', async () => {
    const { admitted, commits, gates, fs } = replica();
    fs.writeFileSync('/a', new Uint8Array([1]));
    fs.syncFile('/a');
    expect(await within(() => commits.length === 1)).toBe(true);
    for (const [k, wait] of [200, 400, 800, 1600, 3200, 3200].entries()) {
      const refused = performance.now();
      gates[k]?.fail(new Error('QuotaExceededError'));
      fs.writeFileSync('/a', new Uint8Array([k]));
      expect(await within(() => commits.length === 2 + k, 2 * wait + 1000)).toBe(true);
      const gap = (admitted[1 + k] ?? 0) - refused;
      expect(gap).toBeGreaterThanOrEqual(wait);
      expect(gap).toBeLessThan(2 * wait);
    }
    gates[6]?.open();
  }, 30_000);
});
