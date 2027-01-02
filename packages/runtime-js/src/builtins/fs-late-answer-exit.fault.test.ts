/**
 * fsync requests a store answers later (OPFS `files`; `replica` after a failed save), one drain answering
 * several: an `exit()` or a fatal error in the first one's callback drops the others, as Node's process
 * ends inside it (B05). `statfs` on OPFS: declared (`DECLARED`). Real `OpfsFsSync` (`files`) over write-throughs a gate holds, the
 * root `NodeProcess`; the absent browser APIs supplied: the OPFS native side, `navigator.storage.estimate`.
 * Each program also runs in live Node (`spawnSync`): rifty gives its lines, status and files. Every program
 * is symmetric (the first callback to run ends the process), so Node's outcome does not race.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync as hostWriteFile, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execPath } from 'node:process';
import { OpfsFsSync } from '@riftydev/vfs';
import { setStoreSpace } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './index.ts';
import {
  handleRealmUnhandledRejection,
  installUnhandledErrorTrap,
} from '../internal/realm-error-traps.ts';
import { resetSyncMirror, setSyncMirror } from './fs-sync-mirror.ts';
import fs from './fs.ts';
import {
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { resetNodeProcessExit } from './process-lifecycle-events.ts';
import { NodeProcess } from './process.ts';
import { setImmediate as guestSetImmediate } from './timers.ts';

const OPEN = `const fd = fs.openSync(P('f'), 'w'); fs.writeSync(fd, 'x'); let n = 0;
process.on('exit', (c) => log('exit ' + c));`;
/** The first callback ends the process (`end`); a later one writes `marker<i>`. */
const cb = (end: string) => `const cb = (e) => { const i = ++n; log('cb ' + (e ? e.code : null));
  if (i === 1) ${end}; fs.writeFileSync(P('marker' + i), 'late'); };`;
const EXIT = 'process.exit(3)';
const THROW = "throw new Error('first')";

const programs: Record<string, string> = {
  'fsync twice, exit()': `${OPEN} ${cb(EXIT)} fs.fsync(fd, cb); fs.fsync(fd, cb);`,
  'fsync and fdatasync, exit()': `${OPEN} ${cb(EXIT)} fs.fsync(fd, cb); fs.fdatasync(fd, cb);`,
  'fdatasync twice, exit()': `${OPEN} ${cb(EXIT)} fs.fdatasync(fd, cb); fs.fdatasync(fd, cb);`,
  'fsync three times, exit()': `${OPEN} ${cb(EXIT)} fs.fsync(fd, cb); fs.fsync(fd, cb); fs.fsync(fd, cb);`,
  'fsync twice, a throw': `${OPEN} ${cb(THROW)} fs.fsync(fd, cb); fs.fsync(fd, cb);`,
  'FileHandle.sync twice, exit()': `let n = 0; process.on('exit', (c) => log('exit ' + c));
    fs.promises.open(P('f'), 'w').then(async (file) => {
      await file.write('x');
      const then = () => { const i = ++n; log('then'); if (i === 1) process.exit(3);
        fs.writeFileSync(P('marker' + i), 'late'); };
      file.sync().then(then); file.datasync().then(then);
    });`,
  'statfs twice, exit()': `let n = 0; process.on('exit', (c) => log('exit ' + c)); ${cb(EXIT)}
    fs.statfs(P('.'), cb); fs.statfs(P('.'), cb);`,
  'promises.statfs twice, exit()': `let n = 0; process.on('exit', (c) => log('exit ' + c));
    const then = () => { const i = ++n; log('then'); if (i === 1) process.exit(3);
      fs.writeFileSync(P('marker' + i), 'late'); };
    fs.promises.statfs(P('.')).then(then); fs.promises.statfs(P('.')).then(then);`,
};
/**
 * A throw an `'uncaughtException'` listener hears, which queues a tick, a job and an immediate: not Node's,
 * declared (`backlog/runtime-js/loop-phase-of-current-turn`, "A throw in an fs callback"). Node has the second
 * callback before the three or after them (118 and 182 of 300 runs, v24.16.0); rifty's every store and fs call
 * between the job and the immediate. Before B05 these two layouts gave Node's first, nearly always.
 */
const HEARD = `const fd = fs.openSync(P('f'), 'w'); fs.writeSync(fd, 'x'); let n = 0;
process.on('uncaughtException', (e) => { log('heard ' + e.message); process.nextTick(() => log('tick'));
  Promise.resolve().then(() => log('job')); setImmediate(() => log('imm')); });
const cb = () => { const i = ++n; log('cb ' + i); if (i === 1) throw new Error('first'); };
fs.fsync(fd, cb); fs.fsync(fd, cb);`;
const HEARD_IN_NODE = [
  'cb 1; heard first; cb 2; tick; job; imm',
  'cb 1; heard first; tick; job; imm; cb 2',
];
const HEARD_HERE = 'cb 1; heard first; tick; job; cb 2; imm';
const MARKERS = ['marker1', 'marker2', 'marker3'];
type OpfsOptions = NonNullable<ConstructorParameters<typeof OpfsFsSync>[2]>;
type PairedAsyncSurface = NonNullable<ConstructorParameters<typeof OpfsFsSync>[1]>;
type ReplicaPersistence = NonNullable<OpfsOptions['replica']>;

/**
 * Not Node's, declared (`backlog/runtime-js/statfs-late-answer-after-exit`): `statfs` keeps the estimate's own
 * job, no completion turn (a `write` asked after it would overtake it more often, in Node never), so two estimates this
 * host answers in one job reach the second callback after the end, and its write lands. Chromium answers each
 * estimate in a task of its own: there the second is dropped (browser-unit `fs-late-answer-exit.spec.ts`).
 */
const DECLARED: Record<string, (node: Outcome) => Outcome> = {
  'statfs twice, exit()': (node) => ({
    ...node,
    lines: [...node.lines, 'cb null'],
    files: ['marker2'],
  }),
  'promises.statfs twice, exit()': (node) => ({
    ...node,
    lines: [...node.lines, 'then'],
    files: ['marker2'],
  }),
};

interface Outcome {
  /** Lines the program printed before the store answered (rifty): its path waits for the drain. */
  readonly early?: number;
  readonly lines: readonly string[];
  readonly status: number | null | undefined;
  readonly files: readonly string[];
}

function inNode(body: string): Outcome {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-b05-'));
  try {
    hostWriteFile(
      join(dir, 'main.js'),
      `const fs = require('node:fs'); const P = (n) => require('node:path').join(__dirname, n);
const log = (s) => fs.writeSync(1, s + '\\n');
${body}`,
    );
    const run = spawnSync(execPath, ['main.js'], { cwd: dir, encoding: 'utf8' });
    return {
      lines: run.stdout.split('\n').filter(Boolean),
      status: run.status,
      files: MARKERS.filter((m) => existsSync(join(dir, m))),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const refuse = () => Promise.reject(new Error('no native handle in this test'));
const nativeRoot = {
  kind: 'directory',
  name: '',
  isSameEntry: () => Promise.resolve(false),
  getFileHandle: refuse,
  getDirectoryHandle: refuse,
  removeEntry: refuse,
  resolve: () => Promise.resolve([]),
} as unknown as FileSystemDirectoryHandle;

interface Disk {
  readonly store: OpfsFsSync;
  /** Paths on the disk. */
  readonly disk: Set<string>;
  /** Persists waiting for the test to let them land. */
  readonly gates: (() => void)[];
}

/** `files` layout: each write-through lands when the test opens its gate. */
function filesLayout(): Disk {
  const disk = new Set<string>();
  const gates: (() => void)[] = [];
  const surface: PairedAsyncSurface = {
    readFile: () => Promise.resolve(new Uint8Array()),
    writeFile: async (path) => {
      await new Promise<void>((open) => gates.push(open));
      disk.add(path);
    },
    rm: () => Promise.resolve(),
  };
  return { disk, gates, store: new OpfsFsSync(nativeRoot, surface) };
}

/**
 * `replica` layout after a failed save (of `/other`, no directory of the program's): a sync request waits
 * for the drain before it (ADR-0682). Each commit lands when the test opens its gate.
 */
async function replicaAfterFailedSave(): Promise<Disk> {
  const disk = new Set<string>();
  const gates: (() => void)[] = [];
  let refuse = false;
  const sink: ReplicaPersistence = {
    assertWritable: () => {},
    commit: async (_ops, records) => {
      if (refuse) throw new DOMException('quota', 'QuotaExceededError');
      await new Promise<void>((open) => gates.push(open));
      for (const r of records) if (r.kind !== 'delete') disk.add(r.path);
      return { base: false };
    },
    closeAfter: () => {},
  };
  const surface: PairedAsyncSurface = {
    readFile: refuse_,
    writeFile: refuse_,
    rm: refuse_,
  };
  const store = new OpfsFsSync(nativeRoot, surface, { replica: sink });
  store.writeFileSync('/seed', new Uint8Array([0]));
  await answered(store.flush(), gates);
  refuse = true;
  store.writeFileSync('/other', new Uint8Array([0]));
  const report = await store.flush();
  expect(report.failures.map((f) => f.path)).toEqual(['/other']);
  refuse = false;
  return { disk, gates, store };
}
function refuse_(): Promise<never> {
  return Promise.reject(new Error('replica writes its image'));
}
async function answered<T>(wait: Promise<T>, gates: (() => void)[]): Promise<T> {
  let done = false;
  void wait.finally(() => {
    done = true;
  });
  while (!done) {
    await turn();
    for (const open of gates.splice(0)) open();
  }
  return wait;
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 2));
const previous = readActiveNodeProcessBootstrap();
let root: NodeProcess;
/** The site's estimates, answered together by `answerEstimates`. */
let estimates: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  vi.stubGlobal('navigator', {
    storage: {
      estimate: () =>
        new Promise((resolve) => estimates.push(() => resolve({ quota: 1 << 30, usage: 0 }))),
    },
  });
  // The site's reading, as an OPFS store opens it (vfs `siteStorageSpace`).
  setStoreSpace(async () => {
    const { quota, usage } = await navigator.storage.estimate();
    return quota === undefined || usage === undefined ? null : { quota, usage };
  });
  root = new NodeProcess();
  setActiveNodeProcessBootstrap(root);
});
afterEach(() => {
  resetNodeProcessExit(root);
  resetSyncMirror();
  setStoreSpace(null);
  estimates = [];
  setActiveNodeProcessBootstrap(previous?.process ?? null, previous?.federated);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
// A throw's report and a promise job's exit, as a realm with a program has them (the page's `error` and
// `unhandledrejection` events are not in this host).
installUnhandledErrorTrap({ addEventListener: () => {} });
const rejection = (reason: unknown, promise: Promise<unknown>): void => {
  if (!handleRealmUnhandledRejection(reason, promise)) throw reason;
};
beforeEach(() => void process.on('unhandledRejection', rejection));
afterEach(() => void process.off('unhandledRejection', rejection));

async function inRifty(body: string, layout: () => Disk | Promise<Disk>): Promise<Outcome> {
  const { disk, gates, store } = await layout();
  setSyncMirror(store);
  const lines: string[] = [];
  const run = new Function('fs', 'process', 'log', 'P', 'setImmediate', body) as (
    ...args: unknown[]
  ) => void;
  run(
    fs,
    root,
    (s: string) => lines.push(s),
    (n: string) => `/${n}`,
    guestSetImmediate,
  );
  for (let i = 0; i < 5; i++) await turn();
  const early = lines.length;
  // One drain answers them all: each gate opened as its write-through starts, the estimates together.
  // Quiet past the replica's batch spacing (100 ms).
  for (let quiet = 0; quiet < 150; ) {
    await turn();
    const opened = [...gates.splice(0), ...estimates.splice(0)];
    for (const open of opened) open();
    quiet = opened.length === 0 ? quiet + 1 : 0;
  }
  return {
    early,
    lines,
    status: (root as unknown as { exitCode?: number }).exitCode,
    files: MARKERS.filter((m) => disk.has(`/${m}`)),
  };
}

const layouts: [string, () => Disk | Promise<Disk>][] = [
  ['files', filesLayout],
  ['replica after a failed save', replicaAfterFailedSave],
];
for (const [layout, open] of layouts)
  describe(layout, () => {
    for (const [name, body] of Object.entries(programs))
      it(`${name}: ${DECLARED[name] ? 'declared' : 'no callback after the end, no late write on the disk'}`, async () => {
        const node = inNode(body);
        const declared = DECLARED[name]?.(node) ?? node;
        // Nothing settles before the store answers: the later answer, not one in the call.
        expect(await inRifty(body, open)).toEqual({ early: 0, ...declared });
      });
    it("fsync twice, a throw 'uncaughtException' hears: declared, the second callback between the job and the immediate", async () => {
      expect(HEARD_IN_NODE).toContain(inNode(HEARD).lines.join('; '));
      expect((await inRifty(HEARD, open)).lines.join('; ')).toBe(HEARD_HERE);
    });
  });
