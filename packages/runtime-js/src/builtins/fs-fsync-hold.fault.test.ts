import { VfsError } from '@riftydev/vfs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import './index.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { handleRealmUnhandledRejection } from '../internal/realm-error-traps.ts';
import { fork } from './child_process.ts';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from './fs-sync-mirror.ts';
import fs, { closeSync, openSync, promises, writeFileSync } from './fs.ts';
import {
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { resetNodeProcessExit } from './process-lifecycle-events.ts';
import { NodeProcess } from './process.ts';
import { setTimeout as guestSetTimeout, setImmediate } from './timers.ts';

/** A store whose durability comes later, as OPFS's drain: `drained()` answers every wait. */
class LaterStore extends MemoryFsSync {
  waits: { resolve: () => void; reject: (error: unknown) => void }[] = [];
  override syncFile(): undefined {
    return new Promise<void>((resolve, reject) => {
      this.waits.push({ resolve, reject });
    }) as unknown as undefined;
  }
  override openFileSync(...args: Parameters<MemoryFsSync['openFileSync']>) {
    const file = super.openFileSync(...args);
    file.syncFile = () => this.syncFile();
    return file;
  }
}

const previous = readActiveNodeProcessBootstrap();
let store: LaterStore;
let root: NodeProcess;
beforeEach(() => {
  store = new LaterStore();
  setSyncMirror(store);
  root = new NodeProcess();
  setActiveNodeProcessBootstrap(root);
  writeFileSync('/f', 'x');
});
afterEach(() => {
  resetSyncMirror();
  setActiveNodeProcessBootstrap(previous?.process ?? null, previous?.federated);
});

const waiting = async (n = 1): Promise<void> => {
  await expect.poll(() => store.waits.length).toBe(n);
  // The turn that asked the store is over: what holds now is the wait alone.
  await new Promise((resolve) => setTimeout(resolve, 5));
};

const calls: [string, (fd: number) => Promise<unknown>][] = [
  ['fsync', (fd) => new Promise((resolve) => fs.fsync(fd, resolve))],
  ['fdatasync', (fd) => new Promise((resolve) => fs.fdatasync(fd, resolve))],
];
for (const [name, call] of calls)
  it(`${name} holds the loop until the store answers, a failure too`, async () => {
    const before = activeRefs();
    const fd = openSync('/f', 'r+');
    const [ok, failed] = [call(fd), call(fd)];
    await waiting(2);
    expect(activeRefs()).toBe(before + 2);
    store.waits[0]?.resolve();
    expect(await ok).toBe(null);
    expect(activeRefs()).toBe(before + 1);
    store.waits[1]?.reject(new VfsError('EIO', '/f'));
    expect(await failed).toMatchObject({ code: 'EIO', syscall: name });
    expect(activeRefs()).toBe(before);
    closeSync(fd);
  });

it('a failure the store already has reaches the callback alone', async () => {
  const heard: unknown[] = [];
  const unhandled = (reason: unknown): void => void heard.push(['unhandled', reason]);
  process.on('unhandledRejection', unhandled);
  try {
    store.syncFile = () => Promise.reject(new VfsError('EIO', '/f')) as unknown as undefined;
    const error = await new Promise((resolve) => fs.fsync(openSync('/f', 'r+'), resolve));
    expect(error).toMatchObject({ code: 'EIO', syscall: 'fsync' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(heard).toEqual([]);
  } finally {
    process.off('unhandledRejection', unhandled);
  }
});

it('FileHandle.sync and datasync hold it', async () => {
  const before = activeRefs();
  const handle = await promises.open('/f', 'r+');
  const both = Promise.all([handle.sync(), handle.datasync()]);
  await waiting(2);
  expect(activeRefs()).toBe(before + 2);
  for (const wait of store.waits) wait.resolve();
  await both;
  expect(activeRefs()).toBe(before);
  await handle.close();
});

/** The fs requests `process.getActiveResourcesInfo()` names. */
const requests = (): number =>
  (root as unknown as NodeJS.Process)
    .getActiveResourcesInfo()
    .filter((name) => name === 'FSReqCallback').length;

it('each wait one drain answers is one request by name until its own callback', async () => {
  const before = activeRefs();
  const fd = openSync('/f', 'r+');
  const left: number[] = [];
  const all = [1, 2, 3].map(
    () => new Promise<void>((done) => fs.fsync(fd, () => done(void left.push(requests())))),
  );
  await waiting(3);
  expect(requests()).toBe(3);
  for (const wait of store.waits) wait.resolve();
  await Promise.all(all);
  expect(left).toEqual([2, 1, 0]);
  expect(activeRefs()).toBe(before);
  closeSync(fd);
});

it('a late callback is a poll-phase one: its immediate runs before its timer, ripe or not, as in Node', async () => {
  const heard: string[] = [];
  const both = new Promise<void>((done) => {
    const hear = (name: string) => () => void (heard.push(name) === 2 && done());
    fs.fsync(openSync('/f', 'r+'), () => {
      guestSetTimeout(hear('timer'), 0);
      setImmediate(hear('immediate'));
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); // the timer is due
    });
  });
  await waiting();
  store.waits[0]?.resolve();
  await both;
  expect(heard).toEqual(['immediate', 'timer']);
});

/** Requests listed in the callbacks of three fsyncs the store answers at once (`backlog/runtime-js/quick-fsync-request-listed-twice`). */
const LISTED = {
  node: [3, 2, 1], // v24.16.0, 60 runs: the request whose callback runs too
  beforeB05: [2, 1, 0], // as every fs call here
  here: [4, 2, 0],
};
it('a wait the store answers at once is listed twice until its callback: declared', async () => {
  const before = activeRefs();
  store.syncFile = () => Promise.resolve() as unknown as undefined;
  const fd = openSync('/f', 'r+');
  const left: number[] = [];
  await Promise.all(
    [1, 2, 3].map(
      () => new Promise<void>((done) => fs.fsync(fd, () => done(void left.push(requests())))),
    ),
  );
  expect(left).toEqual(LISTED.here);
  expect(activeRefs()).toBe(before);
  closeSync(fd);
});

it('the process end lets go of the wait, and its callback never runs', async () => {
  const before = activeRefs();
  const heard: unknown[] = [];
  fs.fsync(openSync('/f', 'r+'), (error: unknown) => heard.push(error));
  await waiting();
  expect(() => root.exit(3)).toThrow();
  expect(activeRefs()).toBe(before);
  resetNodeProcessExit(root); // the realm goes on to its next program
  store.waits[0]?.resolve();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(heard).toEqual([]);
  expect(activeRefs()).toBe(before);
});

for (const [name, answer, line] of [
  ['an answer', (wait: LaterStore['waits'][number]) => wait.resolve(), 'first null'],
  [
    'a refusal',
    (wait: LaterStore['waits'][number]) => wait.reject(new VfsError('EIO', '/f')),
    'first EIO',
  ],
] as const)
  it(`an end between ${name} and its turn lets go of every hold at once, no callback after`, async () => {
    const before = activeRefs();
    const fd = openSync('/f', 'r+');
    const heard: string[] = [];
    let held = -1;
    fs.fsync(fd, (error: NodeJS.ErrnoException | null) => {
      heard.push(`first ${error ? error.code : null}`);
      try {
        root.exit(3);
      } catch {}
      held = activeRefs();
    });
    fs.fsync(fd, () => heard.push('second'));
    await waiting(2);
    for (const wait of store.waits) answer(wait);
    await expect.poll(() => held).toBe(before);
    resetNodeProcessExit(root);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(heard).toEqual([line]);
    expect(activeRefs()).toBe(before);
  });

it('an answer after the end holds nothing', async () => {
  const before = activeRefs();
  fs.fsync(openSync('/f', 'r+'), () => {});
  await waiting();
  expect(() => root.exit(3)).toThrow();
  store.waits[0]?.resolve();
  for (let job = 0; job < 20; job++) {
    await null;
    expect(activeRefs()).toBe(before);
  }
  resetNodeProcessExit(root);
});

it('an end in the turn of the call leaves no hold', async () => {
  const before = activeRefs();
  fs.fsync(openSync('/f', 'r+'), () => {});
  expect(() => root.exit(3)).toThrow();
  expect(store.waits.length).toBe(1); // submitted, as Node joins its pool
  expect(activeRefs()).toBe(before);
});

const child = (source: string) => {
  writeFileSync('/child.js', source);
  const started = fork('/child.js', [], { silent: true, execArgv: [] });
  let out = '';
  started.stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  const closed = new Promise((resolve) =>
    started.on('close', (code, signal) => resolve([code, signal])),
  );
  return { started, closed, out: () => out };
};
const CHILD = `
  const fs = require('node:fs');
  fs.fsync(fs.openSync('/f', 'r+'), (error) => {
    process.stdout.write('synced ' + error + ' ' + (Function('return process')() === process));
  });
`;

it('a child in the same realm lives until its own wait is answered', async () => {
  const { closed, out } = child(CHILD);
  await waiting();
  store.waits[0]?.resolve();
  expect(await closed).toEqual([0, null]);
  expect(out()).toBe('synced null true');
});

for (const [name, open, sync] of [
  ['FileHandle.sync', "fs.promises.open('/f', 'r+')", 'file.sync()'],
  ['fs.fsync', "fs.openSync('/f', 'r+')", 'new Promise((done) => fs.fsync(file, done))'],
])
  it(`a child's ${name} asked after an await holds that child until the store answers`, async () => {
    const { closed, out } = child(`
      const fs = require('node:fs');
      (async () => {
        const file = await ${open};
        await ${sync};
        process.stdout.write('synced');
      })();
    `);
    let ended = false;
    void closed.then(() => {
      ended = true;
    });
    await waiting();
    expect(ended).toBe(false);
    store.waits[0]?.resolve();
    expect(await closed).toEqual([0, null]);
    expect(out()).toBe('synced');
  });

it('a child lives from the answer to its turn', async () => {
  const { closed, out } = child(CHILD);
  await waiting();
  await new Promise<void>((resolve) =>
    globalThis.setImmediate(() => {
      store.waits[0]?.resolve();
      void (async () => {
        for (let job = 0; job < 100; job++) await null; // the answer is heard, its turn queued
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); // what the child's end waits for is due
        resolve();
      })();
    }),
  );
  expect(await closed).toEqual([0, null]);
  expect(out()).toBe('synced null true');
});

for (const [name, source] of [
  ['fs.fsync', "const fd = fs.openSync('/f', 'r+'); fs.fsync(fd, heard); fs.fsync(fd, heard);"],
  [
    'FileHandle.sync',
    "fs.promises.open('/f', 'r+').then((h) => { h.sync().then(heard); h.datasync().then(heard); });",
  ],
])
  it(`a child that exits in the first of two ${name} one drain answers hears no second`, async () => {
    // An `exit()` in a `.then` rejects it: the realm's trap, absent in this host, hears the exit's signal.
    const rejection = (reason: unknown, promise: Promise<unknown>): void => {
      if (!handleRealmUnhandledRejection(reason, promise)) throw reason;
    };
    process.on('unhandledRejection', rejection);
    try {
      const { closed, out } = child(`
        const fs = require('node:fs'); let n = 0;
        const heard = () => { fs.writeFileSync('/heard' + ++n, ''); process.stdout.write('heard '); process.exit(3); };
        ${source}
      `);
      await waiting(2);
      for (const wait of store.waits) wait.resolve();
      expect(await closed).toEqual([3, null]);
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(out()).toBe('heard ');
      expect([store.existsSync('/heard1'), store.existsSync('/heard2')]).toEqual([true, false]);
    } finally {
      process.off('unhandledRejection', rejection);
    }
  });

it('a killed child hears nothing of its wait', async () => {
  const { started, closed, out } = child(CHILD);
  await waiting();
  started.kill('SIGKILL');
  expect(await closed).toEqual([null, 'SIGKILL']);
  store.waits[0]?.resolve();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(out()).toBe('');
});
