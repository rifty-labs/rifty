/**
 * Replica batches are spaced (ADR-0643): an idle drain admits ready ops on main's microtask unless a
 * batch was admitted less than 100 ms ago — then 100 ms after that admission; at once at 4096 ops or
 * 16 MiB of capture, and at once on every barrier for the ops before it (a sync request is none:
 * ADR-0682). The OPFS native side is the absent browser API: commits encode real segments with the
 * replica codec, a gate stands for the native write, and HEAD (the committed segment list) moves only
 * when the gate opens — what a reopen replays with the codec's own `applyReplicaRecords`.
 * Supplied clock (the OS boundary: fake `setTimeout`/`performance`) for the three documented
 * numbers (ADR-0643, Workbench and SDK READMEs), tested at exactly those values; each property they
 * guard keeps a real-clock row below (a stream with real-length commits, admission behind a commit,
 * both caps, the byte de-duplication at a path's last size, a barrier's watermark, the batch behind a
 * commit whole, every barrier, the realm's clock in either install order and under a guest
 * `performance`). Supplied-clock drains get the faked clock through the `timers` seam.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersistOperation } from './opfs-drain-scheduler.ts';
import {
  type DecodedReplicaRecord,
  applyReplicaRecords,
  decodeSegment,
  emptyReplicaEntries,
  encodeSegment,
} from './opfs-replica-codec.ts';
import type { ReplicaImage, ReplicaPersistence, ReplicaRecord } from './opfs-replica-types.ts';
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

const surface: PairedAsyncSurface = {
  readFile: () => Promise.reject(new Error('replica reads its image')),
  writeFile: () => Promise.reject(new Error('replica writes its image')),
  rm: () => Promise.reject(new Error('replica writes its image')),
};

interface Commit {
  /** Ops the batch carries and the file bytes its capture copied. */
  readonly ops: number;
  readonly bytes: number;
  readonly paths: readonly string[];
  /** When the batch was admitted (supplied clock), and the test's mark then. */
  readonly at: number;
  readonly mark: number;
  open(): void;
  fail(error: Error): void;
  /** HEAD holds the segment (or the commit failed). */
  readonly landed: Promise<void>;
}

/** Commits wait for their gate; an opened one becomes the last HEAD segment. */
function replicaDisk(
  options: {
    readonly autoOpen?: boolean;
    /** The native write takes this long (real clock). */
    readonly commitMs?: number;
    readonly mark?: () => number;
  } = {},
) {
  const head: (readonly DecodedReplicaRecord[])[] = [];
  const commits: Commit[] = [];
  let started: (() => void) | null = null;
  let closing: Promise<void> | null = null;
  const sink: ReplicaPersistence = {
    assertWritable: () => {},
    commit: (mutations: readonly PersistOperation[], records: readonly ReplicaRecord[]) => {
      let open!: () => void;
      let fail!: (error: Error) => void;
      const gate = new Promise<void>((resolve, reject) => {
        open = resolve;
        fail = reject;
      });
      const result = (async () => {
        await gate;
        const paths = [...new Set(mutations.flatMap((operation) => operation.paths))];
        const encoded = await encodeSegment(records, paths);
        head.push(await decodeSegment(encoded.bytes, encoded.digest));
        return { base: false };
      })();
      commits.push({
        ops: mutations.length,
        bytes: records.reduce((sum, r) => sum + (r.kind === 'file' ? r.bytes.byteLength : 0), 0),
        paths: records.map((r) => r.path).filter((path) => path !== '/'),
        at: performance.now(),
        mark: options.mark?.() ?? 0,
        open,
        fail,
        landed: result.then(
          () => undefined,
          () => undefined,
        ),
      });
      if (options.autoOpen) open();
      if (options.commitMs !== undefined) setTimeout(open, options.commitMs);
      started?.();
      return result;
    },
    closeAfter: (settled) => {
      closing = settled;
    },
  };
  return {
    sink,
    commits,
    closing: () => closing,
    /** Resolves when the next commit starts. */
    nextCommit: () =>
      new Promise<void>((resolve) => {
        started = () => {
          started = null;
          resolve();
        };
      }),
    /** A new owner over what HEAD holds now. */
    reopen(): OpfsFsSync {
      const entries = emptyReplicaEntries();
      const images = new Map<string, ReplicaImage>();
      for (const segment of head) applyReplicaRecords(entries, segment, images);
      return new OpfsFsSync(root(), surface, {
        replica: replicaDisk().sink,
        initialImage: [...images.values()],
      });
    },
  };
}

type Tree = Record<string, string>;
/** The whole logical tree: dirs, files with their bytes, links with their targets. */
function tree(fs: OpfsFsSync, dir = '/', out: Tree = {}): Tree {
  for (const { name } of fs.readdirSync(dir)) {
    const path = dir === '/' ? `/${name}` : `${dir}/${name}`;
    const stat = fs.lstatSync(path);
    if (stat.isDirectory) {
      out[path] = 'dir';
      tree(fs, path, out);
    } else if (stat.isSymbolicLink) out[path] = `link ${fs.readlinkSync(path)}`;
    else out[path] = Array.from(fs.readFileBytesSync(path)).join(',');
  }
  return out;
}

async function settle(promise: Promise<unknown>): Promise<'pending' | 'resolved' | 'rejected'> {
  let state: 'pending' | 'resolved' | 'rejected' = 'pending';
  promise.then(
    () => {
      state = 'resolved';
    },
    () => {
      state = 'rejected';
    },
  );
  await turn();
  return state;
}

/** One timer turn of whichever clock runs: a timer armed before it fires first. */
async function turn(): Promise<void> {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
  else await new Promise((resolve) => setTimeout(resolve, 0));
}

const REPLICA_GATHER_MS = 100;
const REPLICA_GATHER_MAX_OPS = 4096;
const REPLICA_GATHER_MAX_BYTES = 16 * 1024 * 1024;

const bytes = (...values: number[]) => new Uint8Array(values);

/** A batch was just admitted and has settled: the next ready ops wait out the spacing. */
async function spaced(fs: OpfsFsSync, disk: ReturnType<typeof replicaDisk>): Promise<number> {
  const started = disk.nextCommit();
  fs.writeFileSync('/seed', bytes(0));
  await started;
  const seed = disk.commits.at(-1);
  seed?.open();
  await fs.flush();
  return seed?.at ?? 0;
}

/** A drain on the supplied clock: the timers faked when it opens. */
const supplied = (disk: ReturnType<typeof replicaDisk>) =>
  new OpfsFsSync(root(), surface, {
    replica: disk.sink,
    timers: {
      now: () => performance.now(),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    },
  });

describe('replica batch gathering (ADR-0643)', () => {
  beforeEach(() => {
    vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it(`a write after ${REPLICA_GATHER_MS} quiet ms goes on main's microtask; one sooner after an admission waits exactly until ${REPLICA_GATHER_MS} ms after it`, async () => {
    const disk = replicaDisk({ autoOpen: true });
    const fs = supplied(disk);
    const t0 = performance.now();
    fs.writeFileSync('/a', bytes(1));
    expect(disk.commits).toHaveLength(0); // never inside the mutation
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.commits.map((c) => [c.paths, c.at - t0])).toEqual([[['/a'], 0]]);
    await disk.commits[0]?.landed;
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS / 2);
    fs.writeFileSync('/b', bytes(2));
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS / 2 - 1);
    fs.writeFileSync('/c', bytes(3)); // rides along
    expect(disk.commits).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits.map((c) => [c.paths, c.at - t0])).toEqual([
      [['/a'], 0],
      [['/b', '/c'], REPLICA_GATHER_MS],
    ]);
    await disk.commits[1]?.landed;
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS); // quiet since that admission
    fs.writeFileSync('/d', bytes(4));
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.commits.map((c) => [c.paths, c.at - t0]).at(-1)).toEqual([
      ['/d'],
      2 * REPLICA_GATHER_MS,
    ]);
  });

  it('a timer that fires early (a truncated delay on a finer clock) admits no sooner than 100 ms after the admission', async () => {
    const disk = replicaDisk({ autoOpen: true });
    // Fires a millisecond early, never sooner than 1 ms (Node truncates 99.4 to 99 against a µs clock).
    const early = (run: () => void, ms: number) => globalThis.setTimeout(run, Math.max(1, ms - 1));
    const fs = new OpfsFsSync(root(), surface, {
      replica: disk.sink,
      timers: { now: () => performance.now(), setTimeout: early, clearTimeout },
    });
    const t0 = performance.now();
    fs.writeFileSync('/a', bytes(1));
    await vi.advanceTimersByTimeAsync(0);
    await disk.commits[0]?.landed;
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS / 2);
    fs.writeFileSync('/b', bytes(2)); // armed for 50 ms, fires at 49
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS / 2 - 1);
    expect(disk.commits).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits.map((c) => [c.paths, c.at - t0])).toEqual([
      [['/a'], 0],
      [['/b'], REPLICA_GATHER_MS],
    ]);
  });

  it('behind a commit in flight an op is admitted 100 ms after that commit was, or when it settles if later', async () => {
    const disk = replicaDisk();
    const fs = supplied(disk);
    const t0 = performance.now();
    fs.writeFileSync('/a', bytes(1));
    await vi.advanceTimersByTimeAsync(0); // /a admitted at t0, its commit held
    await vi.advanceTimersByTimeAsync(10);
    fs.writeFileSync('/b', bytes(2));
    await vi.advanceTimersByTimeAsync(10);
    disk.commits[0]?.open();
    await disk.commits[0]?.landed;
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS - 21);
    expect(disk.commits).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b']]);
    expect((disk.commits[1]?.at ?? 0) - t0).toBe(REPLICA_GATHER_MS);
    // Past its spacing while the commit runs: admitted the moment it settles.
    fs.writeFileSync('/c', bytes(3));
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS * 3);
    expect(disk.commits).toHaveLength(2);
    disk.commits[1]?.open();
    await disk.commits[1]?.landed;
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b'], ['/c']]);
  });

  it('a barrier covers the ops before it: a later op gathers as usual; one in flight hurries what queued behind it', async () => {
    const disk = replicaDisk();
    const fs = supplied(disk);
    fs.writeFileSync('/a', bytes(1));
    void fs.flush();
    fs.writeFileSync('/b', bytes(2));
    disk.commits[0]?.open();
    await disk.commits[0]?.landed;
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS - 1);
    expect(disk.commits).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b']]);
    // A barrier while /b's commit runs: /c (before it) starts the moment that commit settles.
    fs.writeFileSync('/c', bytes(3));
    const flushed = fs.flush();
    disk.commits[1]?.open();
    await disk.commits[1]?.landed;
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b'], ['/c']]);
    disk.commits[2]?.open();
    await disk.commits[2]?.landed;
    expect(await settle(flushed)).toBe('resolved');
  });

  it(`inside the spacing, ${REPLICA_GATHER_MAX_OPS} ready ops are admitted at the next turn, never inside the mutation`, async () => {
    const disk = replicaDisk();
    const fs = supplied(disk);
    await spaced(fs, disk);
    for (let i = 0; i < REPLICA_GATHER_MAX_OPS - 1; i++) fs.writeFileSync(`/f${i}`, bytes(1));
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits).toHaveLength(1);
    fs.writeFileSync('/last', bytes(1));
    expect(disk.commits).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.commits.map((c) => c.ops)).toEqual([1, REPLICA_GATHER_MAX_OPS]);
  });

  it(`inside the spacing, ready ops whose capture reaches ${REPLICA_GATHER_MAX_BYTES} bytes are admitted at the next turn; a path counts once, at its last size`, async () => {
    const disk = replicaDisk();
    const fs = supplied(disk);
    await spaced(fs, disk);
    const big = new Uint8Array(REPLICA_GATHER_MAX_BYTES - 1);
    fs.writeFileSync('/big', big);
    fs.writeFileSync('/big', big);
    fs.writeFileSync('/big', big);
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits).toHaveLength(1);
    fs.writeFileSync('/one', bytes(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.commits.map((c) => [c.ops, c.bytes])).toEqual([
      [1, 1],
      [4, REPLICA_GATHER_MAX_BYTES],
    ]);
  });

  it('a write burst (tarball extraction, 48 MiB in 256 KiB pieces within one spacing) is cut at the byte bound', async () => {
    const disk = replicaDisk({ autoOpen: true });
    const fs = supplied(disk);
    const file = 1024 * 1024;
    const piece = new Uint8Array(256 * 1024).fill(7);
    fs.mkdirSync('/pkg');
    for (let f = 0; f < 48; f++) {
      for (let offset = 0; offset < file; offset += piece.byteLength) {
        if (offset === 0) fs.writeFileSync(`/pkg/f${f}`, piece);
        else fs.writeFileRangeSync(`/pkg/f${f}`, piece, offset);
        // One guest write per owner task, 20 µs apart: the whole burst fits in one spacing.
        await vi.advanceTimersByTimeAsync(0.02);
        await Promise.all(disk.commits.map((c) => c.landed));
      }
    }
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    await Promise.all(disk.commits.map((c) => c.landed));
    // Without the bound: one 48 MiB capture. With it: each capture stops one file past the bound.
    expect(disk.commits.length).toBeGreaterThanOrEqual(3);
    for (const commit of disk.commits) {
      expect(commit.bytes).toBeLessThanOrEqual(REPLICA_GATHER_MAX_BYTES + file);
      expect(commit.ops).toBeLessThanOrEqual(REPLICA_GATHER_MAX_OPS);
    }
    const last = disk.reopen().readFileBytesSync('/pkg/f47');
    expect([last.byteLength, last.every((b) => b === 7)]).toEqual([file, true]);
  });

  it("behind a commit in flight the next batch carries everything that arrived, past both caps (main's rule; a batch is never split)", async () => {
    const disk = replicaDisk();
    const fs = supplied(disk);
    fs.mkdirSync('/held');
    fs.writeFileSync('/first', bytes(1));
    void fs.flush(); // starts the commit the rest waits behind
    expect(disk.commits).toHaveLength(1);
    const piece = new Uint8Array(1024 * 1024);
    for (let i = 0; i < 24; i++) {
      fs.writeFileSync(`/held/${i}`, piece);
      for (let k = 0; k < 200; k++) fs.writeFileSync(`/held/${i}-${k}`, bytes(k % 251));
      await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    }
    expect(disk.commits).toHaveLength(1);
    disk.commits[0]?.open();
    await disk.commits[0]?.landed;
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.commits.map((c) => [c.ops, c.bytes])).toEqual([
      [2, 1],
      [24 * 201, 24 * (1024 * 1024 + 200)],
    ]);
  });

  it('killed while ops gather, inside a batch or between batches: a reopen holds exactly the committed prefix', async () => {
    let done = 0;
    const disk = replicaDisk({ mark: () => done });
    const fs = supplied(disk);
    // Live tree after each step: index i = after i steps. A batch is admitted between steps only.
    const prefixes: Tree[] = [tree(fs)];
    let landed = 0;
    const committed = () => disk.commits[landed - 1]?.mark ?? 0;
    const check = () => expect(tree(disk.reopen())).toEqual(prefixes[committed()]);
    const steps: (() => void)[] = [
      () => fs.mkdirSync('/p'),
      () => fs.writeFileSync('/p/a', bytes(1)),
      () => fs.writeFileSync('/p/b', bytes(2, 2)),
      () => fs.writeFileRangeSync('/p/b', bytes(3), null),
      () => fs.renameSync('/p', '/q'),
      () => fs.writeFileSync('/q/c', bytes(4)),
      () => fs.symlinkSync('c', '/q/l'),
      () => fs.rmSync('/q/a'),
      () => fs.writeFileRangeSync('/q/b', bytes(9), 0),
      () => fs.mkdirSync('/q/d/e', { recursive: true }),
      () => fs.renameSync('/q/c', '/q/d/e/c'),
      () => fs.rmSync('/q/d', { recursive: true }),
    ];
    const land = async () => {
      for (const commit of disk.commits.slice(landed)) {
        check(); // killed inside a batch: its gate is still shut
        commit.open();
        await commit.landed;
        landed += 1;
        check(); // killed between batches
        await vi.advanceTimersByTimeAsync(0);
      }
    };
    // Rounds: some steps (gathering), a clock step (a batch may start), its commits land.
    for (const [count, advance] of [
      [2, REPLICA_GATHER_MS],
      [3, REPLICA_GATHER_MS / 2],
      [1, REPLICA_GATHER_MS],
      [4, 0],
      [2, REPLICA_GATHER_MS],
      [0, REPLICA_GATHER_MS],
    ] as const) {
      for (let i = 0; i < count; i++) {
        steps[done]?.();
        done += 1;
        prefixes.push(tree(fs));
        check(); // killed while gathering
      }
      await vi.advanceTimersByTimeAsync(advance);
      await land();
    }
    expect(done).toBe(steps.length);
    const fenced = fs.fence();
    await land();
    await fenced;
    expect(committed()).toBe(steps.length);
    expect(landed).toBe(4);
    check();
  });
});

describe('replica batch gathering on the real clock (ADR-0643)', () => {
  beforeEach(() => {
    vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a write after a quiet spacing is admitted on main's microtask, before a timer armed just before it", async () => {
    const disk = replicaDisk({ autoOpen: true });
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    await spaced(fs, disk);
    // The spacing passes: as long as another drain's whole spacing, admitted after it.
    const other = replicaDisk({ autoOpen: true });
    const ofs = new OpfsFsSync(root(), surface, { replica: other.sink });
    const otherFirst = other.nextCommit();
    ofs.writeFileSync('/x', bytes(1));
    await otherFirst;
    const otherSecond = other.nextCommit();
    ofs.writeFileSync('/y', bytes(1));
    await otherSecond;
    const atTimerTurn = new Promise<number>((resolve) =>
      setTimeout(() => resolve(disk.commits.length), 0),
    );
    fs.writeFileSync('/a', bytes(1));
    expect(disk.commits).toHaveLength(1); // never inside the mutation
    // Not a timer of its own, not a spacing counted from the write.
    expect(await atTimerTurn).toBe(2);
  });

  it('a 1 s stream of writes 10 ms apart, each commit taking 20 ms: one commit per spacing, every write admitted within it', async () => {
    // The drain's own clock readings, passed through: the last one before a commit is its admission.
    let read = 0;
    const now = () => {
      read = performance.now();
      return read;
    };
    const disk = replicaDisk({ commitMs: 20, mark: () => read });
    const fs = new OpfsFsSync(root(), surface, {
      replica: disk.sink,
      timers: { now, setTimeout, clearTimeout },
    });
    const made = new Map<string, number>();
    const t0 = performance.now();
    const WRITES = 100;
    for (let i = 0; i < WRITES; i++) {
      made.set(`/s${i}`, performance.now());
      fs.writeFileSync(`/s${i}`, bytes(i % 251));
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const last = `/s${WRITES - 1}`;
    while (!disk.commits.some((c) => c.paths.includes(last))) await disk.nextCommit();
    await Promise.all(disk.commits.map((c) => c.landed));
    let lag = 0;
    for (const [path, at] of made) {
      const commit = disk.commits.find((c) => c.paths.includes(path));
      lag = Math.max(lag, (commit?.at ?? Number.POSITIVE_INFINITY) - at);
    }
    // About one commit per 100 ms the stream spanned, however slow the timer turns ran: not one
    // per write or per settle (no spacing), not one for the stream (spaced from the last write).
    const windows = Math.ceil(((disk.commits.at(-1)?.at ?? 0) - t0) / REPLICA_GATHER_MS);
    // physical: observed 1.00 commits per window min, margin 2.5× (linux-x64 WSL2, 30 runs at load average 3–13, 2026-12-24)
    expect(disk.commits.length).toBeGreaterThanOrEqual(windows * 0.4);
    // physical: observed 1.09 commits per window max, margin 2.3× (linux-x64 WSL2, 30 runs at load average 3–13, 2026-12-24)
    expect(disk.commits.length).toBeLessThanOrEqual(windows * 2.5);
    // physical: observed 100.1 ms max, margin 2.5× (linux-x64 WSL2, 30 runs at load average 3–13, 2026-12-24)
    expect(lag).toBeLessThan(250);
    const gaps = disk.commits.slice(1).map((c, i) => c.mark - (disk.commits[i]?.mark ?? 0));
    // Never two admissions closer than the spacing, however early a timer fires.
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(REPLICA_GATHER_MS);
    // Lateness past the spacing: a longer spacing would be late by its excess.
    // physical: observed 5.6 ms max, margin 8.9× (linux-x64 WSL2, 30 runs at load average 4–5, 2026-12-24)
    expect(Math.max(...gaps) - REPLICA_GATHER_MS).toBeLessThan(REPLICA_GATHER_MS / 2);
    expect(tree(disk.reopen())[last]).toBe(String((WRITES - 1) % 251));
  });

  // The turn a full gather goes at is the supplied clock's to tell; no load reds this. A cap off by one
  // or more, or one admitting inside the mutation, reds it while the burst outruns the spacing.
  for (const [name, cap, part, unit] of [
    [
      `${REPLICA_GATHER_MAX_OPS} ops`,
      (c: Commit) => c.ops / REPLICA_GATHER_MAX_OPS,
      (fs: OpfsFsSync) => {
        for (let i = 1; i < REPLICA_GATHER_MAX_OPS / 4; i++) fs.writeFileSync('/f', bytes(1));
      },
      (fs: OpfsFsSync) => fs.writeFileSync('/f', bytes(1)),
    ],
    [
      `${REPLICA_GATHER_MAX_BYTES} capture bytes`,
      (c: Commit) => c.bytes / REPLICA_GATHER_MAX_BYTES,
      (fs: OpfsFsSync, i: number) =>
        fs.writeFileSync(`/f${i}`, new Uint8Array(REPLICA_GATHER_MAX_BYTES / 4 - 1)),
      (fs: OpfsFsSync, i: number) => fs.writeFileSync(`/g${i}`, bytes(1)),
    ],
  ] as const) {
    it(`a burst of twice ${name} in quarters, a timer turn inside and after each: no batch is past the cap, one inside the spacing is full`, async () => {
      // The drain's own clock readings, passed through: the last one before a commit is its admission.
      let read = 0;
      const now = () => {
        read = performance.now();
        return read;
      };
      const disk = replicaDisk({ autoOpen: true, mark: () => read });
      const fs = new OpfsFsSync(root(), surface, {
        replica: disk.sink,
        timers: { now, setTimeout, clearTimeout },
      });
      // Behind a commit in flight a batch goes whole: none is while the next ops are written.
      const settled = async () => {
        await turn();
        await Promise.all(disk.commits.map((c) => c.landed));
      };
      await spaced(fs, disk);
      const before = disk.commits.length - 1;
      for (let i = 0; i < 8; i++) {
        part(fs, i); // one short of a quarter
        await settled();
        const admitted = disk.commits.length;
        unit(fs, i);
        expect(disk.commits).toHaveLength(admitted); // never inside the mutation
        await settled();
      }
      const gathered = disk.commits.length;
      await fs.flush();
      const filled = disk.commits.slice(before + 1).map(cap);
      expect(filled.reduce((sum, share) => sum + share, 0)).toBe(2);
      expect(Math.max(...filled)).toBeLessThanOrEqual(1);
      // Admitted inside the spacing (by the drain's own readings), only the cap could have: a full batch.
      // How many were is the load's: the cap was reached 11–61 ms into the 100 (20 runs, 5 at once beside 5
      // busy loops, linux-x64, 2026-12-25); past the spacing a broken cap goes unseen, never a false red.
      // The flush's hurry is not a gather.
      const early = disk.commits
        .slice(before + 1, gathered)
        .filter((c, i) => c.mark - (disk.commits[before + i]?.mark ?? 0) < REPLICA_GATHER_MS);
      expect(early.map(cap)).toEqual(early.map(() => 1));
    });
  }

  it('a path moved or removed with its directory counts toward the byte cap at its size now', async () => {
    const disk = replicaDisk({ autoOpen: true });
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    const half = new Uint8Array(REPLICA_GATHER_MAX_BYTES / 2);
    const warm = new OpfsFsSync(root(), surface, { replica: replicaDisk({ autoOpen: true }).sink });
    warm.writeFileSync('/warm', half);
    await warm.flush();
    const admitted = await spaced(fs, disk);
    fs.mkdirSync('/stage');
    fs.writeFileSync('/stage/x', half);
    fs.renameSync('/stage', '/live'); // /stage/x counted twice, the cap would be reached
    fs.writeFileSync('/y', half);
    fs.rmSync('/y', {});
    fs.rmSync('/live', { recursive: true }); // /live/x still counted, /z below would reach it
    fs.writeFileSync('/z', half);
    await turn();
    // Inside the spacing, so only the cap could have admitted them.
    // physical: observed 22.2 ms max, margin 4.5× (linux-x64 WSL2, 30 runs at load average 4–5, 2026-12-24)
    expect(performance.now() - admitted).toBeLessThan(REPLICA_GATHER_MS);
    expect(disk.commits).toHaveLength(1);
    fs.writeFileSync('/w', half);
    await turn();
    expect(disk.commits).toHaveLength(2);
  });

  it('behind a commit in flight, one op a barrier covers goes the moment that commit settles', async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    fs.writeFileSync('/a', bytes(1));
    void fs.flush(); // /a admitted now, in flight
    fs.writeFileSync('/b', bytes(2));
    const flushed = fs.flush(); // covers /b alone, inside /a's spacing
    disk.commits[0]?.open();
    await disk.commits[0]?.landed;
    await turn();
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b']]);
    disk.commits[1]?.open();
    expect((await flushed).total).toBe(0);
  });

  it('a path counts once toward the byte cap, at its last size', async () => {
    const disk = replicaDisk({ autoOpen: true });
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    const half = new Uint8Array(REPLICA_GATHER_MAX_BYTES / 2);
    const warm = new OpfsFsSync(root(), surface, { replica: replicaDisk({ autoOpen: true }).sink });
    warm.writeFileSync('/warm', half);
    await warm.flush();
    const admitted = await spaced(fs, disk);
    fs.writeFileSync('/a', bytes(1));
    fs.writeFileSync('/a', half); // counted at its first size, /b below would not reach the cap
    fs.writeFileSync('/a', half); // counted twice, the batch would be due now
    await turn();
    // Inside the spacing, so only the cap could have admitted it.
    // physical: observed 4.5 ms max, margin 22× (linux-x64 WSL2, 30 runs at load average 3–13, 2026-12-24)
    expect(performance.now() - admitted).toBeLessThan(REPLICA_GATHER_MS);
    expect(disk.commits).toHaveLength(1);
    fs.writeFileSync('/b', half);
    await turn();
    expect(disk.commits.map((c) => [c.ops, c.bytes])).toEqual([
      [1, 1],
      [4, REPLICA_GATHER_MAX_BYTES],
    ]);
  });

  it('a barrier covers only the ops before it; the next batch is admitted on the spacing and goes whole', async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    fs.writeFileSync('/a', bytes(1));
    const flushed = fs.flush(); // /a in flight
    const tB = performance.now();
    fs.writeFileSync('/b', bytes(2)); // after the barrier: gathers
    disk.commits[0]?.open();
    await flushed;
    await turn();
    // Inside the spacing from /a's admission, so only a barrier could have admitted /b.
    // physical: observed 19.1 ms max, margin 5.2× (linux-x64 WSL2, 30 runs at load average 3–13, 2026-12-24)
    expect(performance.now() - tB).toBeLessThan(REPLICA_GATHER_MS);
    expect(disk.commits).toHaveLength(1);
    // No later write re-arms it: the settle armed the spacing.
    await disk.nextCommit();
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b']]);
    // Behind that commit, past the ops cap: one batch at its settle, never split.
    for (let i = 0; i <= REPLICA_GATHER_MAX_OPS; i++) fs.writeFileSync(`/q${i}`, bytes(1));
    const third = disk.nextCommit();
    disk.commits[1]?.open();
    await third;
    expect(disk.commits.map((c) => c.ops)).toEqual([1, 1, REPLICA_GATHER_MAX_OPS + 1]);
    disk.commits[2]?.open();
    await disk.commits[2]?.landed;
    await turn();
    expect(disk.commits).toHaveLength(3);
  });

  it('behind a commit in flight an op past its spacing is admitted the moment that commit settles', async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    fs.writeFileSync('/a', bytes(1));
    void fs.flush(); // /a admitted now, in flight
    fs.writeFileSync('/b', bytes(2));
    // The commit runs past /b's spacing: as long as another drain's whole spacing after its admission.
    const other = replicaDisk({ autoOpen: true });
    const ofs = new OpfsFsSync(root(), surface, { replica: other.sink });
    const otherFirst = other.nextCommit();
    ofs.writeFileSync('/x', bytes(1));
    await otherFirst;
    const otherSecond = other.nextCommit();
    ofs.writeFileSync('/y', bytes(1));
    await otherSecond;
    const started = disk.nextCommit();
    disk.commits[0]?.open();
    await disk.commits[0]?.landed;
    const settled = performance.now();
    await started;
    const late = (disk.commits[1]?.at ?? 0) - settled;
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b']]);
    // Not a fresh spacing from the settle.
    // physical: observed 1.3 ms max, margin 37× (linux-x64 WSL2, 30 runs at load average 3–13, 2026-12-24)
    expect(late).toBeLessThan(REPLICA_GATHER_MS / 2);
    disk.commits[1]?.open();
  });

  for (const order of [
    'opens, then a guest realm installs its timers (no-COI owner)',
    'a guest realm installed its timers, then opens (runtime Worker)',
  ] as const) {
    it(`arms, re-arms, clears and watches on the realm's own timers: ${order}`, async () => {
      const disk = replicaDisk();
      const realm = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
      const guest = vi.fn(() => {
        throw new Error('a guest timer');
      });
      const installsFirst = order.startsWith('a guest');
      let fs: OpfsFsSync | null = null;
      if (!installsFirst)
        fs = new OpfsFsSync(root(), surface, { replica: disk.sink, ioReportTimeoutMs: 20 });
      // Installed for the rest of the row: a guest's timers die with its invocation or its exit.
      Object.assign(globalThis, { setTimeout: guest, clearTimeout: guest });
      try {
        fs ??= new OpfsFsSync(root(), surface, { replica: disk.sink, ioReportTimeoutMs: 20 });
        const seed = disk.nextCommit();
        fs.writeFileSync('/s', bytes(1));
        await seed; // its watchdog armed
        disk.commits[0]?.open();
        await fs.flush(); // settled: the next write gathers
        const timed = disk.nextCommit();
        fs.writeFileSync('/x', bytes(1)); // inside the spacing: its timer admits it
        await timed;
        disk.commits[1]?.open();
        await fs.flush();
        const started = disk.nextCommit();
        fs.writeFileSync('/a', bytes(1)); // inside the spacing: arms its timer
        fs.writeFileSync('/big', new Uint8Array(REPLICA_GATHER_MAX_BYTES)); // the cap: clears it
        await started; // arms the report watchdog
        expect(disk.commits.map((c) => c.paths)).toEqual([['/s'], ['/x'], ['/a', '/big']]);
        // The native commit is wedged; the watchdog still bounds flush().
        expect((await fs.flush()).total).toBe(2);
        expect(guest).not.toHaveBeenCalled();
      } finally {
        Object.assign(globalThis, realm);
        disk.commits[2]?.open();
      }
    });
  }

  it("a guest that replaces the realm's `performance` (fake timers) mid-spacing moves no admission", async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    fs.writeFileSync('/a', bytes(1));
    void fs.flush(); // /a in flight
    fs.writeFileSync('/b', bytes(2)); // its spacing counts from /a's admission, on the realm's clock
    // The guest's fake clock started a minute after the realm's (a tab open a minute).
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() - 60_000);
    const second = disk.nextCommit();
    disk.commits[0]?.open();
    await second; // a spacing read on the guest's clock would end a minute later
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b']]);
    disk.commits[1]?.open();
  });

  const barriers: Record<
    string,
    (fs: OpfsFsSync, disk: ReturnType<typeof replicaDisk>) => Promise<unknown>
  > = {
    'flush()': (fs) => fs.flush(),
    'fence()': (fs) => fs.fence(),
    // Not `syncFile()`: a sync request joins the spaced batch (ADR-0682, opfs-sync-fsync.fault.test.ts).
    'persistMutation()': (fs) => fs.persistMutation(() => fs.writeFileSync('/b', bytes(2))),
    'closeAll()': (fs, disk) => {
      fs.closeAll();
      const closing = disk.closing();
      if (!closing) throw new Error('closeAll handed the store no barrier');
      return closing;
    },
  };

  for (const [name, barrier] of Object.entries(barriers)) {
    it(`${name} admits every op before it at once and resolves only once they are committed`, async () => {
      const disk = replicaDisk();
      const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
      fs.writeFileSync('/a', bytes(1));
      const done = barrier(fs, disk);
      // No clock advance: the batch is in flight now.
      expect(disk.commits).toHaveLength(1);
      expect(disk.commits[0]?.paths).toContain('/a');
      expect(await settle(done)).toBe('pending');
      disk.commits[0]?.open();
      await disk.commits[0]?.landed;
      expect(await settle(done)).toBe('resolved');
      expect(tree(disk.reopen())['/a']).toBe('1');
    });
  }

  it('release() lets the next writer in only with no native write under way, landed or failed', async () => {
    const disk = replicaDisk();
    const freed = vi.fn(() => true);
    const replica = { ...disk.sink, release: freed };
    const fs = new OpfsFsSync(root(), surface, { replica });
    fs.writeFileSync('/a', bytes(1));
    const flushed = fs.flush();
    expect(fs.release()).toBe(false);
    disk.commits[0]?.open();
    expect((await flushed).total).toBe(0);
    // A write the program made since: the next writer must not meet it.
    fs.writeFileSync('/b', bytes(2));
    expect(fs.release()).toBe(false);
    expect(freed).not.toHaveBeenCalled();
    const failing = fs.flush();
    disk.commits[1]?.fail(new Error('EIO'));
    expect((await failing).total).toBe(1);
    expect(fs.release()).toBe(true);
    expect(freed).toHaveBeenCalledTimes(1);
  });
});

describe('replica reads wait for what can change their answer (ADR-0643 §7)', () => {
  beforeEach(() => {
    vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A committed tree, then the spacing: the next write gathers. */
  async function committed(): Promise<OpfsFsSync> {
    const fs = new OpfsFsSync(root(), surface, { replica: replicaDisk({ autoOpen: true }).sink });
    for (const dir of ['/d/e', '/p']) fs.mkdirSync(dir, { recursive: true });
    for (const file of ['/d/x', '/d/e/g', '/p/f']) fs.writeFileSync(file, bytes(1));
    await fs.flush();
    return fs;
  }

  const cases: readonly [
    string,
    (fs: OpfsFsSync) => void,
    readonly (readonly [path: string, children: boolean, waits: boolean])[],
  ][] = [
    ['a write', (fs) => fs.writeFileSync('/d/x', bytes(2)), [['/d/x', false, true]]],
    ["a parent's rm -r", (fs) => fs.rmSync('/d', { recursive: true }), [['/d/x', false, true]]],
    [
      'a rename: both ends',
      (fs) => fs.renameSync('/d/x', '/d/y'),
      [
        ['/d/x', false, true],
        ['/d/y', false, true],
      ],
    ],
    ["an ancestor's rename", (fs) => fs.renameSync('/p', '/q'), [['/q/f', false, true]]],
    [
      'a create directly inside: listing and mtime',
      (fs) => fs.writeFileSync('/d/new', bytes(1)),
      [
        ['/d', true, true],
        ['/d', false, false],
      ],
    ],
    ['a remove directly inside', (fs) => fs.rmSync('/d/x'), [['/d', true, true]]],
    ['a create directly inside /', (fs) => fs.writeFileSync('/new', bytes(1)), [['/', true, true]]],
    // A grandchild changes neither its grandparent's listing nor its mtime.
    ['a grandchild', (fs) => fs.writeFileSync('/d/e/g', bytes(2)), [['/d', true, false]]],
    ['nothing', () => {}, [['/d/x', true, false]]],
  ];

  for (const [name, op, reads] of cases) {
    it(`${name}: ${reads.map(([path, children, waits]) => `${path}${children ? ' (children)' : ''} ${waits ? 'waits' : 'does not'}`).join(', ')}`, async () => {
      const fs = await committed();
      op(fs);
      const barriers = reads.map(([path, children]) => fs.readBarrier(path, children));
      expect(barriers.map((barrier) => barrier !== undefined)).toEqual(reads.map(([, , w]) => w));
      await Promise.all(barriers);
      for (const [path, children] of reads) expect(fs.readBarrier(path, children)).toBeUndefined();
    });
  }

  it('a directory read waits for a child in the next batch after the batch before it settles', async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    fs.mkdirSync('/d');
    const first = disk.nextCommit();
    fs.writeFileSync('/d/a', bytes(1));
    void fs.flush();
    await first; // /d and /d/a in flight
    fs.writeFileSync('/d/b', bytes(2)); // behind it: the next batch
    const second = disk.nextCommit();
    disk.commits[0]?.open();
    await second;
    expect(disk.commits[1]?.paths).toContain('/d/b');
    expect(disk.commits[1]?.paths).not.toContain('/d/a');
    expect(fs.readBarrier('/d', true)).toBeDefined();
    disk.commits[1]?.open();
    await fs.flush();
    expect(fs.readBarrier('/d', true)).toBeUndefined();
  });

  it("the installer's clean check: a pending op at a path or above it makes it unclean; a child leaves a directory clean", async () => {
    const fs = await committed();
    expect(fs.isPersistenceClean('/d')).toBe(true);
    fs.writeFileSync('/d/x', bytes(2)); // a direct child: the directory still exists
    expect(fs.isPersistenceClean('/d')).toBe(true);
    expect(fs.isPersistenceClean('/d/x')).toBe(false);
    fs.mkdirSync('/d', { recursive: true });
    expect(fs.isPersistenceClean('/d')).toBe(false);
    expect(fs.isPersistenceClean('/d/e/g')).toBe(false);
    await fs.flush();
    expect(fs.isPersistenceClean('/d')).toBe(true);
  });

  it('a wedged commit releases a read at the report timeout, and the next read of it at once', async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink, ioReportTimeoutMs: 20 });
    try {
      const started = disk.nextCommit();
      fs.writeFileSync('/w', bytes(1));
      await fs.readBarrier('/w', false); // never opened: the report timeout releases it
      await started;
      expect(await settle(fs.readBarrier('/w', false) ?? Promise.resolve())).toBe('resolved');
    } finally {
      disk.commits[0]?.open();
    }
  });

  it('a failed commit leaves the read as main leaves it: resolved, nothing pending after', async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    const started = disk.nextCommit();
    fs.writeFileSync('/f', bytes(1));
    const barrier = fs.readBarrier('/f', false);
    await started;
    disk.commits[0]?.fail(new Error('quota'));
    await expect(barrier).resolves.toBeUndefined();
    expect(fs.readBarrier('/f', false)).toBeUndefined();
  });
});
