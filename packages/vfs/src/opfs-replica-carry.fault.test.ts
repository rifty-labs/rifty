/**
 * Fault classes: torn-state × quota-perm-fail (docs/process/rules/fault-classes.md). A model over the real
 * `OpfsFsSync` + `OpfsReplicaStore` (codec, segments, HEAD): random scripts of writes, mkdir, rm -r (a
 * removed directory often made again), rename, sync requests, install holds and barriers, on a small base
 * or a large one, while the disk refuses commits — commit k, two in a row, by size (room for a batch,
 * not for the whole tree), then gives room. A refusal hits only a commit whose ops a sync request covered
 * or that follows one (ADR-0682 §4; an uncovered failure is ADR-0643 §4's declared gap). Oracle at each
 * HEAD that lands, in order: a reopen is the live tree at one capture since the last, an install hold
 * notwithstanding; an appended segment records each path once (a replaced one: delete, then image), each a
 * path touched since the last landing or a directory above one, and each a path its header lists, under
 * one (never '/') or a directory above one; its header lists only touched paths, every path it deletes and
 * none under a root it deletes; a sync request is answered in the call only on a store with nothing
 * unsaved; a spaced admission after k refusals in a row waits at least min(100 · 2^k, 3200) ms from the
 * last (exactly: `opfs-sync-fsync.fault.test.ts`). Out of it: a caller that cannot wait
 * (`syncFile(path, true)`) and the 30 s commit timeout (the clock stands while a commit is in flight).
 * The native OPFS is the absent browser API (a map of files that answers a segment the same way within
 * one step of the clock); the drain's clock is supplied (the OS boundary); the store's own retry clock is
 * the host's, and each step waits for its commits to settle, so a script replays from its seed whatever
 * the host's speed.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { replicaRetry } from './fs-sync.ts';
import { PERSIST_OPERATION_REPORT_TIMEOUT_MS } from './opfs-drain-scheduler.ts';
import { decodeSegment } from './opfs-replica-codec.ts';
import { OpfsReplicaStore } from './opfs-replica-store.ts';
import { OpfsFsSync, type PairedAsyncSurface } from './opfs-sync.ts';

const REPLICA_GATHER_MS = 100;
const REFUSED_SPACING_CAP_MS = 3200;
const STEP_MS = 50;
const hostSetTimeout = globalThis.setTimeout;
const realSleep = (ms: number) => new Promise<void>((r) => hostSetTimeout(r, ms));

/** The disk: one directory of files, each replaced on `close`; `refuse` answers each write. */
function nativeOpfs(files: Map<string, Uint8Array<ArrayBuffer>>, disk: Disk) {
  class NativeFile {
    constructor(readonly name: string) {}
    async getFile() {
      return new File([files.get(this.name) ?? new Uint8Array()], this.name);
    }
    async createSyncAccessHandle() {
      return {
        close() {
          disk.freed = (disk.freed ?? 0) + 1;
        },
      };
    }
    async createWritable() {
      let next = new Uint8Array();
      disk.activity++;
      disk.firstWriteAt ??= performance.now();
      return {
        write: async (bytes: Uint8Array<ArrayBuffer>) => {
          next = new Uint8Array(bytes);
        },
        close: async () => {
          disk.activity++;
          if (disk.hold) await disk.hold;
          if (disk.refuse(this.name, next)) {
            disk.last = 'refused';
            throw new DOMException('refused', 'QuotaExceededError');
          }
          files.set(this.name, next as Uint8Array<ArrayBuffer>);
          if (this.name.startsWith('segment-')) disk.written = { name: this.name, bytes: next };
          if (this.name === 'HEAD') {
            disk.last = 'landed';
            disk.heads.push({ files: new Map(files), appended: disk.written });
            disk.written = undefined;
          }
        },
        abort: async () => {},
      };
    }
  }
  vi.stubGlobal('FileSystemFileHandle', NativeFile);
  const directory = {
    getDirectoryHandle: async () => directory,
    async *[Symbol.asyncIterator]() {
      yield ['.rifty-replica-v1', directory];
    },
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      return new NativeFile(name);
    },
    removeEntry: async (name: string) => files.delete(name),
  };
  return directory as unknown as FileSystemDirectoryHandle;
}

interface Segment {
  name: string;
  bytes: Uint8Array;
}
interface Disk {
  /** Times the writer's guard was closed. */
  freed?: number;
  hold?: Promise<void>;
  activity: number;
  /** The supplied clock at the first native write since cleared, and at the last refusal. */
  firstWriteAt?: number | undefined;
  refusedAt?: number;
  /** A refusal after the last HEAD that landed: the store holds something unsaved. */
  last?: 'refused' | 'landed';
  /** Each HEAD that landed: the disk then, and the segment written last before it. */
  heads: { files: Map<string, Uint8Array<ArrayBuffer>>; appended?: Segment | undefined }[];
  written?: Segment | undefined;
  /** The store's commits not settled yet: seen, each call goes through as it is. */
  inFlight: number;
  refuse(name: string, bytes: Uint8Array): boolean;
}

const surface: PairedAsyncSurface = {
  readFile: () => Promise.reject(new Error('replica reads its image')),
  writeFile: () => Promise.reject(new Error('replica writes its image')),
  rm: () => Promise.reject(new Error('replica writes its image')),
};

const mounted: OpfsFsSync[] = [];
async function mount(files: Map<string, Uint8Array<ArrayBuffer>>, disk: Disk) {
  const { store, images } = await OpfsReplicaStore.open(nativeOpfs(files, disk));
  const commit = store.commit.bind(store);
  store.commit = (...args) => {
    disk.inFlight++;
    return commit(...args).finally(() => disk.inFlight--);
  };
  const fs = new OpfsFsSync(nativeOpfs(files, disk), surface, {
    replica: store,
    initialImage: images,
    timers: {
      now: () => performance.now(),
      setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
      clearTimeout: (id) => globalThis.clearTimeout(id),
    },
  });
  mounted.push(fs);
  return fs;
}

/** The tree as a program sees it: kind, mode, bytes or target per path. */
function walk(fs: OpfsFsSync): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (path: string) => {
    const st = fs.lstatSync(path);
    if (st.isSymbolicLink) out.set(path, 'link');
    else if (st.isDirectory) {
      out.set(path, `dir ${st.mode}`);
      for (const d of fs.readdirSync(path))
        visit(path === '/' ? `/${d.name}` : `${path}/${d.name}`);
    } else out.set(path, `file ${st.mode} ${Array.from(fs.readFileBytesSync(path)).join(',')}`);
  };
  visit('/');
  return out;
}

/** Seeded: a failing script replays from its seed. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
  };
}

/** `{"version":1,"paths":[…]}` of a segment. */
function headerPaths(bytes: Uint8Array): string[] {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const at = text.indexOf('{"version":1,"paths":');
  if (at < 0) throw new Error('segment header not found');
  const end = text.indexOf(']}', at);
  return (JSON.parse(text.slice(at, end + 2)) as { paths: string[] }).paths;
}

type Mode = 'commit-k' | 'two-in-a-row' | 'by-size' | 'then-room';
/** What the scripts of a mode reached: commits left unsaved, and landings that carried them. */
const seen_ = { refused: 0, recovered: 0 };

async function script(seed: number, mode: Mode) {
  const r = rng(seed);
  // The disk's room: its own stream, so the script is the seed's whatever the host's timing.
  const roomRng = rng(seed ^ 0x9e3779b9);
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  // Test-side model of the store's health: refused since the last landing.
  let carrying = false;
  let lastOp = 0;
  let lastSync = -1;
  // A write may be refused when what it holds is covered (every op before the last sync request) or
  // follows a refusal: judged as it is written.
  const mayRefuse = () => carrying || lastSync >= lastOp;
  let refusalsLeft = 0;
  let room = Number.POSITIVE_INFINITY;
  let refused = false;
  let consecutive = 0;
  /** The disk's answer per segment in this step of the clock: the store asking again for room
   * (on the host's clock) hears it again, however often the host lets it ask. */
  const answered = new Map<string, boolean>();
  const disk: Disk = {
    activity: 0,
    heads: [],
    inFlight: 0,
    refuse(name, bytes) {
      if (!name.startsWith('segment-')) return false;
      const answer =
        answered.get(name) ??
        (mayRefuse() && ((refusalsLeft > 0 && refusalsLeft-- > 0) || bytes.length > room));
      answered.set(name, answer);
      if (answer) {
        refused = true;
        disk.refusedAt = performance.now();
      }
      return answer;
    },
  };
  const fs = await mount(files, disk);
  let ops = 0;
  const removedDirs: string[] = [];
  const dirname = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/';
  let barriers = 0;
  const releases: (() => void)[] = [];
  /** Paths touched since the last landing, by the op that touched them. */
  const touchedBy = new Map<string, number>();
  let landedState = new Map([['/', 'dir 493']]);
  let lastRefusal = Number.NEGATIVE_INFINITY;

  const dirs = () => [...walk(fs)].filter(([, v]) => v.startsWith('dir')).map(([p]) => p);
  const entries = () => [...walk(fs).keys()].filter((p) => p !== '/');
  const child = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
  const op = (run: () => void, paths: readonly string[]) => {
    try {
      run();
    } catch {
      return; // EEXIST, ENOTEMPTY, …: nothing changed
    }
    const now = [...walk(fs).keys()];
    lastOp = ++ops;
    for (const p of paths) {
      touchedBy.set(p, lastOp);
      for (const q of now) if (q.startsWith(`${p}/`)) touchedBy.set(q, lastOp);
    }
  };
  /** The native writes judged so far. */
  let judged = disk.activity;
  /** The trees a commit since the last landing may have captured: at each tick, barrier and release;
   * a barrier or a release admits in the call. */
  const snapshots: { tree: Map<string, string>; through: number }[] = [];
  const snapshot = () => snapshots.push({ tree: walk(fs), through: lastOp });
  /** A barrier or a release since the last judged window: its commit is no spaced one. */
  let hurried = false;
  const barrier = (p: Promise<unknown>) => {
    snapshot();
    hurried = true;
    barriers++;
    void p.then(
      () => barriers--,
      () => barriers--,
    );
  };
  /** What one window of native writes did; cleared once it is judged. */
  const clear = () => {
    refused = false;
    disk.firstWriteAt = undefined;
  };

  /** Judges native writes not judged yet, once the store's host-clock retries are over. */
  async function judge() {
    // A settle admits the next due batch: in this wait, so on this tree.
    snapshot();
    await settle();
    if (disk.activity === judged) return;
    const admitted = disk.firstWriteAt ?? performance.now();
    if (!hurried && barriers === 0 && Number.isFinite(lastRefusal)) {
      const wait = Math.min(REPLICA_GATHER_MS * 2 ** consecutive, REFUSED_SPACING_CAP_MS);
      expect(
        admitted - lastRefusal,
        `seed ${seed}: spaced admission after ${consecutive} refusals`,
      ).toBeGreaterThanOrEqual(wait);
    }
    // Every HEAD that landed, in order: each reopens to one capture, no earlier than the last one's.
    for (const { files: onDisk, appended } of disk.heads.splice(0)) {
      if (carrying) seen_.recovered++;
      carrying = false;
      consecutive = 0;
      lastRefusal = Number.NEGATIVE_INFINITY;
      const reopened = await mount(new Map(onDisk), {
        activity: 0,
        heads: [],
        inFlight: 0,
        refuse: () => false,
      });
      const state = walk(reopened);
      // An install hold notwithstanding: a capture is the whole live tree (ADR-0682 §2).
      const at = snapshots.findIndex(
        (c) => JSON.stringify([...c.tree]) === JSON.stringify([...state]),
      );
      if (at < 0)
        expect(state, `seed ${seed}: a landed HEAD reopens to no capture since the last`).toEqual(
          snapshots.at(-1)?.tree,
        );
      const through = snapshots[at]?.through ?? 0;
      // A later commit captures this tree or a later one.
      snapshots.splice(0, at);
      landedState = state;
      const base = [...onDisk.keys()].filter((n) => n.startsWith('segment-')).length === 1;
      if (appended && !base) {
        const header = headerPaths(appended.bytes);
        const gone = header.filter((p) => !state.has(p));
        for (const p of header)
          for (const d of gone)
            expect(p.startsWith(`${d}/`), `seed ${seed}: ${p} listed under deleted ${d}`).toBe(
              false,
            );
        const touched = [...touchedBy.keys()];
        for (const p of header)
          expect(touchedBy.has(p), `seed ${seed}: header lists untouched ${p}`).toBe(true);
        // A record is a header path, under one (not '/'), or a directory above one.
        const covers = (h: string, r: string, kind: string) =>
          h === r ||
          (h !== '/' && r.startsWith(`${h}/`)) ||
          (kind === 'dir' && (r === '/' || h.startsWith(`${r}/`)));
        // An append holds the touched paths and the directories above them, each once, no other path.
        const digest = appended.name.slice('segment-'.length, -'.bin'.length);
        const records = (await decodeSegment(new Uint8Array(appended.bytes), digest)).map(
          ({ record }) => record,
        );
        if (records.length > 0)
          expect(header.length, `seed ${seed}: empty header`).toBeGreaterThan(0);
        // Each path once, bar a replaced one: its delete, then its image.
        const kinds = new Map<string, string>();
        for (const { path, kind } of records) {
          const was = kinds.get(path);
          expect(
            was === undefined || (was === 'delete' && kind !== 'delete'),
            `seed ${seed}: ${path} recorded ${was} then ${kind}`,
          ).toBe(true);
          kinds.set(path, kind);
        }
        for (const record of records) {
          expect(
            touched.some(
              (p) => p === record.path || record.path === '/' || p.startsWith(`${record.path}/`),
            ),
            `seed ${seed}: an append captured untouched ${record.path}`,
          ).toBe(true);
          expect(
            header.some((h) => covers(h, record.path, record.kind)),
            `seed ${seed}: ${record.kind} ${record.path} recorded, no header path covers it`,
          ).toBe(true);
          if (record.kind === 'delete')
            expect(header, `seed ${seed}: deleted ${record.path} not in the header`).toContain(
              record.path,
            );
        }
      }
      for (const [p, by] of touchedBy) if (by <= through) touchedBy.delete(p);
    }
    if (disk.last === 'refused' && refused) {
      seen_.refused++;
      carrying = true;
      consecutive++;
      lastRefusal = disk.refusedAt ?? performance.now();
    }
    hurried = false;
    clear();
    judged = disk.activity;
  }

  /** One tick of the supplied clock; native writes are judged as they come. */
  async function tick(ms: number) {
    await judge();
    snapshot();
    for (let t = 0; t <= ms; t += STEP_MS) {
      room =
        mode === 'by-size' && roomRng.next() < 0.5
          ? 200 + roomRng.int(400)
          : Number.POSITIVE_INFINITY;
      answered.clear();
      await vi.advanceTimersByTimeAsync(t === 0 ? 0 : STEP_MS);
      await judge();
      if (vi.getTimerCount() === 0 && !pending()) break; // nothing is due on this clock
    }
  }
  /** An op not yet settled: gathered, held, or in a commit. */
  const pending = () =>
    ['/', ...walk(fs).keys(), ...touchedBy.keys()].some((p) => fs.hasPendingInside(p));
  /** Until the store's commits settle: their native writes and retries run on the host's clock. */
  async function settle() {
    for (;;) {
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 3; i++) await new Promise<void>((r) => setImmediate(r));
      if (disk.inFlight === 0) return;
      await realSleep(1);
    }
  }

  if (mode === 'commit-k' || mode === 'two-in-a-row') refusalsLeft = 0;
  // Half the scripts start on a large base: a commit after a refusal then appends (the batch is small
  // beside the base), the other half's go to the whole tree.
  if (seed % 2 === 0) {
    op(() => fs.writeFileSync('/ballast', new Uint8Array(4 * 1024)), ['/ballast']);
    await tick(REPLICA_GATHER_MS);
  }
  for (let step = 0; step < 60; step++) {
    // Each mode's refusals wait for a commit they may hit (see the header).
    if (mode === 'commit-k' && step % 12 === r.int(12)) refusalsLeft = 1;
    if (mode === 'two-in-a-row' && step % 20 === 5) refusalsLeft = 2;
    if (mode === 'then-room' && step % 15 === 7) refusalsLeft = 2 + r.int(3);
    const choice = r.next();
    if (choice < 0.3) {
      const dir = r.pick(dirs());
      const p = child(dir, `f${r.int(4)}`);
      op(() => fs.writeFileSync(p, new Uint8Array(1 + r.int(40)).fill(step)), [p]);
    } else if (choice < 0.38) {
      // A directory removed is often made again: its old children stay gone.
      const again = removedDirs.filter((d) => fs.existsSync(dirname(d)) && !fs.existsSync(d));
      const p =
        again.length > 0 && r.next() < 0.6 ? r.pick(again) : child(r.pick(dirs()), `d${r.int(3)}`);
      op(() => {
        fs.mkdirSync(p);
        fs.writeFileSync(child(p, 'f0'), new Uint8Array([step]));
      }, [p, child(p, 'f0')]);
    } else if (choice < 0.43) {
      const p = child(r.pick(dirs()), `bulk${step}`);
      const kids = Array.from({ length: 24 }, (_, i) => `${p}/k${i}`);
      op(() => {
        fs.mkdirSync(p);
        for (const k of kids) fs.writeFileSync(k, new Uint8Array([step, 1]));
      }, [p, ...kids]);
    } else if (choice < 0.5) {
      const all = entries();
      if (all.length > 0) {
        const p = r.pick(all);
        if (fs.statSync(p, false).isDirectory) removedDirs.push(p);
        op(() => fs.rmSync(p, { recursive: true, force: true }), [p]);
      }
    } else if (choice < 0.56) {
      const all = entries();
      if (all.length > 0) {
        const src = r.pick(all);
        const target = r.pick(dirs().filter((d) => d !== src && !d.startsWith(`${src}/`)));
        const dst = child(target, `m${r.int(3)}`);
        op(() => fs.renameSync(src, dst), [src, dst]);
      }
    } else if (choice < 0.68) {
      const fileList = [...walk(fs)].filter(([, v]) => v.startsWith('file')).map(([p]) => p);
      if (fileList.length > 0) {
        const p = r.pick(fileList);
        // This await lets the drain's microtask admit: on this tree.
        snapshot();
        await judge(); // what the store knows by now
        let answer: Promise<void> | undefined;
        try {
          answer = fs.syncFile(p);
        } catch (error) {
          expect.fail(`seed ${seed}: a sync request threw in the call: ${String(error)}`);
        }
        expect(
          answer === undefined,
          `seed ${seed}: answered in the call iff nothing is unsaved`,
        ).toBe(!carrying);
        if (answer) barrier(answer);
        else lastSync = lastOp;
      }
    } else if (choice < 0.72) {
      releases.push(fs.holdSaving());
    } else if (choice < 0.76) {
      const release = releases.shift();
      if (release) {
        // A release saves what it held at once: a barrier for the spacing too.
        release();
        snapshot();
        hurried = true;
      }
    } else if (choice < 0.8) {
      barrier(fs.flush());
    } else {
      const ms = r.pick([0, 10, 50, 100, 200, 400, 800]);
      await tick(ms);
    }
  }
  for (const release of releases.splice(0)) {
    release();
    snapshot();
    hurried = true;
  }
  await tick(4 * REFUSED_SPACING_CAP_MS);
  for (let i = 0; i < 20 && pending(); i++) await tick(0);
  await judge();
}

beforeEach(() => {
  vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
});
afterEach(() => {
  for (const fs of mounted.splice(0)) fs.closeAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('reports queued writes at batch timeout and each retry immediately, but fences until the disk catches up', async () => {
  vi.restoreAllMocks();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let refuse = false;
  const disk: Disk = {
    activity: 0,
    heads: [],
    inFlight: 0,
    refuse: () => {
      if (!refuse) return false;
      refuse = false;
      return true;
    },
  };
  const fs = await mount(files, disk);
  const retry = replicaRetry(fs);
  if (!retry) throw new Error('expected a replica');
  fs.mkdirSync('/deps');
  await fs.flush();
  let release!: () => void;
  disk.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  for (let i = 0; i < 1024; i++) fs.writeFileSync(`/deps/${i}`, Uint8Array.of(i));
  const active = fs.flush();
  fs.writeFileSync('/before', Uint8Array.of(1));
  const queued = fs.flush();
  await vi.advanceTimersByTimeAsync(PERSIST_OPERATION_REPORT_TIMEOUT_MS);
  expect((await active).total).toBe(1025);
  expect((await queued).anyFailure?.((path) => path === '/before')).toBe(true);
  retry((path) => path.startsWith('/deps/'));
  fs.writeFileSync('/after', Uint8Array.of(2));
  let settled = false;
  const fence = fs.fence().then(() => {
    settled = true;
  });
  const blocked = await fs.flush();
  expect(blocked.total).toBe(1026);
  expect(blocked.failures.every((f) => f.message.includes('blocked behind timed out'))).toBe(true);
  expect(settled).toBe(false);
  refuse = true;
  release();
  await fence;
  expect((await fs.flush()).total).toBe(0);
  const live = walk(fs);
  fs.closeAll();
  const diskFs = await mount(files, disk);
  expect(walk(diskFs)).toEqual(live);
});

it('release() closes the guard of a store at rest, not of one whose write or HEAD is under way', async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const disk: Disk = { activity: 0, heads: [], inFlight: 0, refuse: () => false };
  const fs = await mount(files, disk);
  let open!: () => void;
  disk.hold = new Promise((resolve) => {
    open = resolve;
  });
  fs.writeFileSync('/a', Uint8Array.of(1));
  const flushed = fs.flush();
  await vi.waitFor(() => expect(disk.activity).toBeGreaterThan(1)); // its segment is being closed
  expect(fs.release()).toBe(false);
  expect(disk.freed).toBeUndefined();
  open();
  await flushed;
  expect(fs.release()).toBe(true);
  expect(disk.freed).toBe(1);
  const next = await mount(files, disk);
  expect(next.readFileBytesSync('/a')).toEqual(Uint8Array.of(1));
});

it('a scoped retry restores the live replacement including a child already healed, past the failure sample', async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let full = false;
  const disk: Disk = { activity: 0, heads: [], inFlight: 0, refuse: () => full };
  const fs = await mount(files, disk);
  const put = (path: string, value: number) => fs.writeFileSync(path, Uint8Array.of(value));
  fs.mkdirSync('/deps');
  put('/deps/old', 1);
  put('/gone', 2);
  expect((await fs.flush()).total).toBe(0);
  full = true;
  for (let i = 0; i < 24; i++) put(`/other${i}`, 0);
  fs.rmSync('/deps', { recursive: true });
  fs.mkdirSync('/deps');
  // Cross the gather limit before the last child. No partial replacement may land.
  for (let i = 0; i < 4096; i++) put(`/deps/f${i}`, 0);
  put('/deps/lost', 3);
  put('/deps/healed', 4);
  fs.symlinkSync('lost', '/deps/link');
  fs.rmSync('/gone');
  expect((await fs.flush()).total).toBeGreaterThan(24);
  full = false;
  put('/deps/healed', 5);
  const report = await fs.flush();
  expect(report.anyFailure?.((path) => path === '/deps/healed')).toBe(false);
  expect(report.failures.every((f) => f.path.startsWith('/other'))).toBe(true);
  const before = fs.lstatSync('/deps/healed');
  const matches = (path: string) => !path.startsWith('/other');
  full = true;
  const attempts = disk.activity;
  const retry = replicaRetry(fs);
  if (!retry) throw new Error('expected a replica');
  retry(matches);
  const failed = await fs.flush();
  expect(disk.activity).toBeGreaterThan(attempts);
  expect(failed.anyFailure?.(matches)).toBe(true);
  full = false;
  const heads = disk.heads.length;
  retry(matches);
  const kept = await fs.flush();
  expect(disk.heads).toHaveLength(heads + 1);
  expect(kept.total).toBe(24);
  expect(kept.anyFailure?.(matches)).toBe(false);
  expect(fs.lstatSync('/deps/healed')).toEqual(before);
  fs.closeAll();
  const reopened = await mount(files, disk);
  expect(reopened.existsSync('/gone')).toBe(false);
  expect(reopened.existsSync('/other0')).toBe(false);
  expect(reopened.existsSync('/deps/old')).toBe(false);
  expect(reopened.readFileBytesSync('/deps/lost')).toEqual(Uint8Array.of(3));
  expect(reopened.readFileBytesSync('/deps/healed')).toEqual(Uint8Array.of(5));
  expect(reopened.readlinkSync('/deps/link')).toBe('lost');
});

/** What `flush()` names against what a reopen reads, in random scripts of directories replaced, refusals and scoped
 * retries refused again. A retry asks for the roots alone: what was saved under one since is on the disk, and named no more. */
it('random scripts of refused retries: what is not on the disk is named, and a refused retry names nothing new', async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  const PATHS = ['/d', '/d/x', '/d/y', '/d/y/z', '/g', '/g/x', '/f'];
  const reached = { unsaved: 0, refusedRetries: 0, savedUnderRoot: 0 };
  const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);
  for (let seed = 1; seed <= 150; seed++) {
    const r = rng(seed * 7919);
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    let full = false;
    const disk: Disk = { activity: 0, heads: [], inFlight: 0, refuse: () => full };
    const fs = await mount(files, disk);
    const retry = replicaRetry(fs);
    if (!retry) throw new Error('expected a replica');
    /** Judges one report; its paths. */
    const named = async () => {
      const paths = new Set<string>();
      (await fs.flush()).anyFailure?.((path) => {
        paths.add(path);
        return false;
      });
      const live = walk(fs);
      const back = await mount(new Map(files), { ...disk, refuse: () => false });
      const kept = walk(back);
      back.closeAll();
      for (const [path, entry] of live)
        if (kept.get(path) !== entry) {
          reached.unsaved++;
          expect(paths.has(path), `seed ${seed}: ${path} is not saved and not named`).toBe(true);
        } else if (
          [...paths].some((root) => root !== path && under(path, root)) &&
          !paths.has(path)
        )
          reached.savedUnderRoot++;
      for (const path of kept.keys())
        if (!live.has(path)) {
          reached.unsaved++;
          const gone = [...paths].some((root) => under(path, root));
          expect(gone, `seed ${seed}: ${path} is still there and not named`).toBe(true);
        }
      return paths;
    };
    // The state asked about: a root still failed, its children made and saved since.
    fs.mkdirSync('/d');
    fs.writeFileSync('/d/x', Uint8Array.of(1));
    await fs.flush();
    full = true;
    if (r.int(2) === 0) {
      fs.rmSync('/d', { recursive: true });
      fs.mkdirSync('/d');
    } else fs.renameSync('/d', '/g');
    await named();
    full = false;
    for (let step = 0; step < 25; step++) {
      const path = r.pick(PATHS);
      const roll = r.int(10);
      try {
        if (roll < 4) fs.writeFileSync(path, Uint8Array.of(r.int(250)));
        else if (roll < 6) fs.mkdirSync(path);
        else if (roll < 7) fs.rmSync(path, { recursive: true });
        else if (roll < 8) fs.renameSync(path, r.pick(PATHS));
        else if (roll < 9) fs.chmodSync(path, r.pick([0o600, 0o700]));
        else fs.syncFile(path, true);
      } catch {
        // EEXIST, ENOENT, EIO, …: the script goes on
      }
      if (r.int(3) > 0) continue;
      const before = await named();
      if (before.size > 0 && r.int(2) === 0) {
        full = true;
        retry(r.int(2) === 0 ? () => true : (p) => under(p, path));
        const after = await named();
        reached.refusedRetries++;
        expect(
          [...after].filter((p) => !before.has(p)),
          `seed ${seed}: named after a refused retry alone`,
        ).toEqual([]);
      }
      full = r.int(2) === 0;
    }
    full = false;
    retry(() => true);
    expect([...(await named())], `seed ${seed}: named after a retry with room`).toEqual([]);
    fs.closeAll();
  }
  expect(reached.unsaved).toBeGreaterThan(100);
  expect(reached.refusedRetries).toBeGreaterThan(50);
  expect(reached.savedUnderRoot).toBeGreaterThan(100);
}, 60_000);

const MODES: readonly Mode[] = ['commit-k', 'two-in-a-row', 'by-size', 'then-room'];
for (const mode of MODES) {
  it(
    `random scripts, the disk refusing ${mode}: every landed HEAD reopens to the live tree at its capture`,
    {
      timeout: 120_000,
    },
    async () => {
      seen_.refused = 0;
      seen_.recovered = 0;
      for (let seed = 1; seed <= 30; seed++) await script(seed * 7919 + MODES.indexOf(mode), mode);
      // The scripts reach what they test: refused commits, and later landings that carried them.
      expect(seen_.refused).toBeGreaterThanOrEqual(5);
      expect(seen_.recovered).toBeGreaterThanOrEqual(3);
    },
  );
}
