/**
 * Replica batches gather (ADR-0643): an idle drain admits ready ops 100 ms after the first was
 * enqueued, at once at 4096 ops or 16 MiB of capture, and at once on every barrier for the ops
 * before it. The OPFS native side is the absent browser API: commits encode real segments with the
 * replica codec, a gate stands for the native write, and HEAD (the committed segment list) moves
 * only when the gate opens — what a reopen replays with the codec's own `applyReplicaRecords`.
 * Supplied clock (the OS boundary: fake `setTimeout`/`performance`) for the three documented
 * numbers (ADR-0643, Workbench and SDK READMEs), tested at exactly those values; each property they
 * guard keeps a real-clock row below (a stream across windows with real-length commits, admission
 * behind a commit, both caps, the byte de-duplication at a path's last size, a barrier's watermark,
 * the batch behind a commit whole, every barrier, the realm's clock in either install order and
 * under a guest `performance`). Supplied-clock drains get the faked clock through the `timers` seam.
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

  it(`an op waits exactly ${REPLICA_GATHER_MS} ms on an idle drain; ops of the window ride along`, async () => {
    const disk = replicaDisk();
    const fs = supplied(disk);
    const t0 = performance.now();
    fs.writeFileSync('/a', bytes(1));
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS / 2);
    fs.writeFileSync('/b', bytes(2));
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS / 2 - 1);
    expect(disk.commits).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits.map((c) => [c.paths, c.at - t0])).toEqual([
      [['/a', '/b'], REPLICA_GATHER_MS],
    ]);
  });

  it('behind a commit in flight an op is admitted at its own deadline, or when that commit settles if later', async () => {
    const disk = replicaDisk();
    const fs = supplied(disk);
    fs.writeFileSync('/a', bytes(1));
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS);
    const t1 = performance.now();
    fs.writeFileSync('/b', bytes(2)); // due at t1 + W
    await vi.advanceTimersByTimeAsync(10);
    disk.commits[0]?.open();
    await disk.commits[0]?.landed;
    await vi.advanceTimersByTimeAsync(REPLICA_GATHER_MS - 11);
    expect(disk.commits).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b']]);
    expect((disk.commits[1]?.at ?? 0) - t1).toBe(REPLICA_GATHER_MS);
    // Past its deadline while the commit runs: admitted the moment it settles.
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

  it(`a gather of ${REPLICA_GATHER_MAX_OPS} ops is admitted at the next turn, never inside the mutation`, async () => {
    const disk = replicaDisk();
    const fs = supplied(disk);
    for (let i = 0; i < REPLICA_GATHER_MAX_OPS - 1; i++) fs.writeFileSync(`/f${i}`, bytes(1));
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits).toHaveLength(0);
    fs.writeFileSync('/last', bytes(1));
    expect(disk.commits).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.commits.map((c) => c.ops)).toEqual([REPLICA_GATHER_MAX_OPS]);
  });

  it(`a gather whose capture reaches ${REPLICA_GATHER_MAX_BYTES} bytes is admitted at the next turn; a path counts once, at its last size`, async () => {
    const disk = replicaDisk();
    const fs = supplied(disk);
    const big = new Uint8Array(REPLICA_GATHER_MAX_BYTES - 1);
    fs.writeFileSync('/big', big);
    fs.writeFileSync('/big', big);
    fs.writeFileSync('/big', big);
    await vi.advanceTimersByTimeAsync(1);
    expect(disk.commits).toHaveLength(0);
    fs.writeFileSync('/one', bytes(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.commits.map((c) => [c.ops, c.bytes])).toEqual([[4, REPLICA_GATHER_MAX_BYTES]]);
  });

  it('a write burst on an idle drain (tarball extraction, 48 MiB in 256 KiB pieces within one window) is cut at the byte bound', async () => {
    const disk = replicaDisk({ autoOpen: true });
    const fs = supplied(disk);
    const file = 1024 * 1024;
    const piece = new Uint8Array(256 * 1024).fill(7);
    fs.mkdirSync('/pkg');
    for (let f = 0; f < 48; f++) {
      for (let offset = 0; offset < file; offset += piece.byteLength) {
        if (offset === 0) fs.writeFileSync(`/pkg/f${f}`, piece);
        else fs.writeFileRangeSync(`/pkg/f${f}`, piece, offset);
        // One guest write per owner task, 20 µs apart: the whole burst fits in one window.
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
    expect(landed).toBe(3);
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

  it('a 1 s stream of writes 10 ms apart, each commit taking 20 ms: one commit per window, every write admitted within its window', async () => {
    const disk = replicaDisk({ commitMs: 20 });
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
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
    // About one commit per window the stream spanned, however slow the timer turns ran: not one
    // per write or per settle (no window), not one for the stream (a sliding one).
    const windows = Math.ceil(((disk.commits.at(-1)?.at ?? 0) - t0) / REPLICA_GATHER_MS);
    // physical: observed 0.91 commits per window, margin 2.3× (linux-x64 WSL2, 30 runs at load average 5, 2026-12-23)
    expect(disk.commits.length).toBeGreaterThanOrEqual(windows * 0.4);
    // physical: observed 0.91 commits per window, margin 2.2× (linux-x64 WSL2, 30 runs at load average 5, 2026-12-23)
    expect(disk.commits.length).toBeLessThanOrEqual(windows * 2);
    // physical: observed 109.5 ms, margin 2.3× (linux-x64 WSL2, 30 runs at load average 5, 2026-12-23)
    expect(lag).toBeLessThan(250);
    expect(tree(disk.reopen())[last]).toBe(String((WRITES - 1) % 251));
  });

  it(`a gather of ${REPLICA_GATHER_MAX_OPS} ops, or of ${REPLICA_GATHER_MAX_BYTES} capture bytes, is admitted at the next timer turn`, async () => {
    const disk = replicaDisk({ autoOpen: true });
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    for (let i = 0; i < REPLICA_GATHER_MAX_OPS; i++) fs.writeFileSync(`/f${i}`, bytes(1));
    expect(disk.commits).toHaveLength(0);
    await turn();
    expect(disk.commits.map((c) => c.ops)).toEqual([REPLICA_GATHER_MAX_OPS]);
    await disk.commits[0]?.landed;
    await turn();
    fs.writeFileSync('/big', new Uint8Array(REPLICA_GATHER_MAX_BYTES));
    await turn();
    expect(disk.commits.map((c) => c.bytes)).toEqual([
      REPLICA_GATHER_MAX_OPS,
      REPLICA_GATHER_MAX_BYTES,
    ]);
  });

  it('a path counts once toward the byte cap, at its last size', async () => {
    const disk = replicaDisk({ autoOpen: true });
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    const half = new Uint8Array(REPLICA_GATHER_MAX_BYTES / 2);
    const warm = new OpfsFsSync(root(), surface, { replica: replicaDisk({ autoOpen: true }).sink });
    warm.writeFileSync('/warm', half);
    await warm.flush();
    const t0 = performance.now();
    fs.writeFileSync('/a', bytes(1));
    fs.writeFileSync('/a', half); // counted at its first size, /b below would not reach the cap
    fs.writeFileSync('/a', half); // counted twice, the gather would be due now
    await turn();
    // Inside the 100 ms window, so only the cap could have admitted it.
    // physical: observed 41.3 ms, margin 2.4× (linux-x64 WSL2, 60 runs at load average 5, 2026-12-23)
    expect(performance.now() - t0).toBeLessThan(REPLICA_GATHER_MS);
    expect(disk.commits).toHaveLength(0);
    fs.writeFileSync('/b', half);
    await turn();
    expect(disk.commits.map((c) => [c.ops, c.bytes])).toEqual([[4, REPLICA_GATHER_MAX_BYTES]]);
  });

  it('a barrier covers only the ops before it; the next batch is admitted on its own deadline and goes whole', async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    fs.writeFileSync('/a', bytes(1));
    const flushed = fs.flush(); // /a in flight
    const tB = performance.now();
    fs.writeFileSync('/b', bytes(2)); // after the barrier: gathers
    disk.commits[0]?.open();
    await flushed;
    await turn();
    // Inside /b's window, so only a barrier could have admitted it.
    // physical: observed 22.5 ms, margin 4.4× (linux-x64 WSL2, 30 runs at load average 5, 2026-12-23)
    expect(performance.now() - tB).toBeLessThan(REPLICA_GATHER_MS);
    expect(disk.commits).toHaveLength(1);
    // No later write re-arms it: the settle armed its deadline.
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

  it('behind a commit in flight an op past its deadline is admitted the moment that commit settles', async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    fs.writeFileSync('/a', bytes(1));
    void fs.flush(); // /a in flight
    fs.writeFileSync('/b', bytes(2));
    // The commit runs (about) past /b's deadline: as long as another drain's whole gather window.
    const other = replicaDisk({ autoOpen: true });
    const otherStarted = other.nextCommit();
    new OpfsFsSync(root(), surface, { replica: other.sink }).writeFileSync('/x', bytes(1));
    await otherStarted;
    const started = disk.nextCommit();
    disk.commits[0]?.open();
    await disk.commits[0]?.landed;
    const settled = performance.now();
    await started;
    const late = (disk.commits[1]?.at ?? 0) - settled;
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b']]);
    // Not a fresh window from the settle.
    // physical: observed 1.6 ms, margin 31× (linux-x64 WSL2, 30 runs at load average 3, 2026-12-23)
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
      const started = disk.nextCommit();
      let fs: OpfsFsSync | null = null;
      if (!installsFirst)
        fs = new OpfsFsSync(root(), surface, { replica: disk.sink, ioReportTimeoutMs: 20 });
      // Installed for the rest of the row: a guest's timers die with its invocation or its exit.
      Object.assign(globalThis, { setTimeout: guest, clearTimeout: guest });
      try {
        fs ??= new OpfsFsSync(root(), surface, { replica: disk.sink, ioReportTimeoutMs: 20 });
        fs.writeFileSync('/a', bytes(1)); // arms the deadline
        fs.writeFileSync('/big', new Uint8Array(REPLICA_GATHER_MAX_BYTES)); // re-arms: clears it
        await started; // admitted by the realm's timer: arms the report watchdog
        expect(disk.commits.map((c) => c.paths)).toEqual([['/a', '/big']]);
        // The native commit is wedged; the watchdog still bounds flush().
        expect((await fs.flush()).total).toBe(2);
        expect(guest).not.toHaveBeenCalled();
      } finally {
        Object.assign(globalThis, realm);
        disk.commits[0]?.open();
      }
    });
  }

  it("a guest that replaces the realm's `performance` mid-gather (fake timers from 0) moves no deadline", async () => {
    const disk = replicaDisk();
    const fs = new OpfsFsSync(root(), surface, { replica: disk.sink });
    fs.writeFileSync('/a', bytes(1));
    void fs.flush(); // /a in flight
    fs.writeFileSync('/b', bytes(2)); // its window starts on the realm's clock
    // The guest's fake clock started a minute after the realm's (a tab open a minute).
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() - 60_000);
    const second = disk.nextCommit();
    disk.commits[0]?.open();
    await second; // a deadline read on the guest's clock would lie a minute ahead
    expect(disk.commits.map((c) => c.paths)).toEqual([['/a'], ['/b']]);
    disk.commits[1]?.open();
  });

  const barriers: Record<
    string,
    (fs: OpfsFsSync, disk: ReturnType<typeof replicaDisk>) => Promise<unknown>
  > = {
    'flush()': (fs) => fs.flush(),
    'fence()': (fs) => fs.fence(),
    'syncFile()': (fs) => fs.syncFile('/a'),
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
});
