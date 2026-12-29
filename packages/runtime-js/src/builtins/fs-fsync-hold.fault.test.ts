import { VfsError } from '@riftydev/vfs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import './index.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { fork } from './child_process.ts';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from './fs-sync-mirror.ts';
import fs, { closeSync, openSync, promises, writeFileSync } from './fs.ts';
import {
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { resetNodeProcessExit } from './process-lifecycle-events.ts';
import { NodeProcess } from './process.ts';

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

it('a killed child hears nothing of its wait', async () => {
  const { started, closed, out } = child(CHILD);
  await waiting();
  started.kill('SIGKILL');
  expect(await closed).toEqual([null, 'SIGKILL']);
  store.waits[0]?.resolve();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(out()).toBe('');
});
