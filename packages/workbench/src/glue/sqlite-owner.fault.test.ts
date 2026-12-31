import { getEventListeners } from 'node:events';
import { SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import type { VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { type GuestLayout, createGuestLayout } from '../workers/guest-layout.ts';
import { ProjectTerminalFsSync } from '../workers/project-terminal-namespace.ts';
import { installSqliteOwner, sqliteCall, sqliteControl } from './sqlite-owner.ts';

function connect(dispatcher: SyncRpcDispatcher, layout?: GuestLayout) {
  const { ring } = createSabRing();
  const caller = dispatcher.attach(ring, { callerPid: 7 });
  const call = (method: string, payload: unknown) =>
    dispatcher.dispatch({ method, payload }, caller);
  return {
    caller,
    control: sqliteControl(call, layout),
    call,
    kill: () => dispatcher.detach(ring),
  };
}

function setup(guard?: VfsMutationGuard) {
  const fs = new MemoryFsSync();
  const owner = new SyncRpcDispatcher();
  installSqliteOwner(owner, () => fs, guard);
  return { fs, owner };
}

const path = '/app.db';
const open = { op: 'open', path, create: true, exclusive: false } as const;

it('one table for callers with the same pid, including failed upgrades', () => {
  const { owner } = setup();
  const a = connect(owner);
  const b = connect(owner);
  const c = connect(owner);
  const x = a.control(open);
  const y = b.control(open);
  const z = c.control(open);
  expect(new Set([x, y, z]).size).toBe(3);
  const lock = (id: number, level: number) => ({ op: 'lock', id, path, level }) as const;
  expect(a.control(lock(x, 1))).toBe(0);
  expect(b.control(lock(y, 1))).toBe(0);
  expect(b.control(lock(y, 2))).toBe(0);
  expect(a.control({ op: 'reserved', path, id: x })).toBe(1);
  expect(a.control(lock(x, 2))).toBe(5);
  expect(b.control(lock(y, 4))).toBe(5);
  expect(c.control(lock(z, 1))).toBe(5);
  b.kill();
  expect(c.control(lock(z, 1))).toBe(0);
  expect(a.control(lock(x, 2))).toBe(0);
  expect(a.control(lock(x, 4))).toBe(5);
  c.control({ op: 'unlock', path, id: z, level: 0 });
  expect(a.control(lock(x, 4))).toBe(0);
  expect(c.control(lock(z, 1))).toBe(5);
  a.control({ op: 'unlock', path, id: x, level: 1 });
  expect(c.control(lock(z, 1))).toBe(0);
  expect(c.control(lock(z, 2))).toBe(0);
  expect(() => a.control(lock(z, 4))).toThrow();
  const d = connect(owner);
  const u = d.control(open);
  a.kill();
  c.kill();
  expect(d.control(lock(u, 1))).toBe(0);
  expect(d.control(lock(u, 4))).toBe(0);
  d.kill();
});

it('never truncates a racing creator and fences an open awaiting its mutation guard on worker death', async () => {
  const pending: Array<() => void> = [];
  const guard: VfsMutationGuard = async (_, apply) => {
    await new Promise<void>((ok) => pending.push(ok));
    return apply();
  };
  const { owner, fs } = setup(guard);
  const a = connect(owner);
  const b = connect(owner);
  const first = a.call('sqlite.file', open);
  const second = b.call('sqlite.file', open);
  pending.shift()?.();
  await first;
  fs.writeFileRangeSync(path, new Uint8Array([1, 2, 3]), 0);
  pending.shift()?.();
  expect(await second).not.toBe(await first);
  expect([...fs.readFileBytesSync(path)]).toEqual([1, 2, 3]);
  const late = a.call('sqlite.file', { ...open, path: '/late' });
  a.kill();
  pending.shift()?.();
  await expect(late).rejects.toThrow();
  expect(fs.existsSync('/late')).toBe(false);
  b.kill();
});

it('refuses missing, exclusive, stale and closed files and resizes only the opened file', () => {
  const { owner, fs } = setup();
  const a = connect(owner);
  expect(() => a.control({ ...open, create: false })).toThrow();
  const id = a.control(open);
  expect(() => a.control({ ...open, exclusive: true })).toThrow();
  fs.writeFileRangeSync(path, new Uint8Array([1, 2, 3]), 0);
  a.control({ op: 'truncate', path, id, size: 2 });
  a.control({ op: 'truncate', path, id, size: 4 });
  expect([...fs.readFileBytesSync(path)]).toEqual([1, 2, 0, 0]);
  fs.rmSync(path, {});
  fs.writeFileSync(path, new Uint8Array([9]));
  expect(() => a.control({ op: 'truncate', path, id, size: 0 })).toThrow();
  a.control({ op: 'close', path, id });
  expect(() => a.control({ op: 'lock', path, id, level: 1 })).toThrow();
  expect([...fs.readFileBytesSync(path)]).toEqual([9]);
  a.kill();
});

it('keeps EXCLUSIVE on the renamed inode and lets a replacement lock independently', () => {
  const { owner, fs } = setup();
  const a = connect(owner);
  const b = connect(owner);
  const id = a.control(open);
  expect(a.control({ op: 'lock', path, id, level: 1 })).toBe(0);
  expect(a.control({ op: 'lock', path, id, level: 4 })).toBe(0);
  fs.renameSync(path, '/moved');
  const moved = { path: '/moved', id: b.control({ ...open, path: '/moved' }) };
  const fresh = { path, id: b.control(open) };
  expect(b.control({ op: 'reserved', ...moved })).toBe(1);
  expect(b.control({ op: 'lock', ...moved, level: 1 })).toBe(5);
  expect(b.control({ op: 'reserved', ...fresh })).toBe(0);
  expect(b.control({ op: 'lock', ...fresh, level: 1 })).toBe(0);
  expect(b.control({ op: 'lock', ...fresh, level: 4 })).toBe(0);
  a.kill();
  expect(b.control({ op: 'lock', ...moved, level: 1 })).toBe(0);
  expect(b.control({ op: 'lock', ...moved, level: 4 })).toBe(0);
  b.kill();
});

it('maps handles through the same project and private mounts as fs', () => {
  const { owner, fs } = setup();
  const layout = createGuestLayout('/home/project', '/workspace/tree');
  const guest = new ProjectTerminalFsSync(fs, layout);
  fs.mkdirSync(layout.projectRoot, { recursive: true });
  const child = connect(owner, layout);
  const peer = connect(owner);
  for (const [guestPath, ownerPath] of [
    ['/home/project/app.db', '/workspace/tree/app.db'],
    ['/tmp/app.db', '/workspace/guest/tmp/app.db'],
  ] as const) {
    guest.writeFileSync(guestPath, new Uint8Array([1]));
    const id = child.control({ ...open, path: guestPath, create: false });
    expect(child.control({ op: 'lock', path: guestPath, id, level: 1 })).toBe(0);
    expect(child.control({ op: 'lock', path: guestPath, id, level: 2 })).toBe(0);
    const other = peer.control({ ...open, path: ownerPath, create: false });
    expect(peer.control({ op: 'reserved', path: ownerPath, id: other })).toBe(1);
  }
  expect(() => child.control(open)).toThrow();
  child.kill();
  for (const ownerPath of ['/workspace/tree/app.db', '/workspace/guest/tmp/app.db']) {
    const id = peer.control({ ...open, path: ownerPath, create: false });
    expect(peer.control({ op: 'reserved', path: ownerPath, id })).toBe(0);
  }
  owner.detachAll();
});

it('a quota failure after create publishes no handle, and denied resizes leave bytes intact', async () => {
  const quota = new DOMException('quota', 'QuotaExceededError');
  let applied = false;
  const { owner, fs } = setup(async (_, apply) => {
    if (!applied) {
      await apply();
      applied = true;
    }
    throw quota;
  });
  const a = connect(owner);
  const signal = a.caller.detached!;
  const before = getEventListeners(signal, 'abort').length;
  await expect(a.call('sqlite.file', open)).rejects.toBe(quota);
  expect(fs.existsSync(path)).toBe(true);
  expect(getEventListeners(signal, 'abort')).toHaveLength(before);
  fs.writeFileSync(path, new Uint8Array([1, 2]));
  const id = a.control(open);
  for (const size of [0, 4]) {
    await expect(a.control({ op: 'truncate', path, id, size })).rejects.toBe(quota);
    expect([...fs.readFileBytesSync(path)]).toEqual([1, 2]);
  }
  a.kill();
});

it.each(['write', 'delete'] as const)('rechecks the inode after a delayed %s guard', async (op) => {
  let resume!: () => void;
  const { owner, fs } = setup(async (_, apply) => {
    await new Promise<void>((resolve) => {
      resume = resolve;
    });
    return apply();
  });
  fs.writeFileSync(path, new Uint8Array([1]));
  const a = connect(owner);
  const pending =
    op === 'write'
      ? a.control({ op, path, id: a.control(open), offset: 0, data: new Uint8Array([2]) })
      : a.control({ op, path });
  fs.renameSync(path, '/moved');
  fs.writeFileSync(path, new Uint8Array([3]));
  resume();
  await expect(pending).rejects.toThrow(/replaced/);
  expect([...fs.readFileBytesSync(path)]).toEqual([3]);
  a.kill();
});

it('keeps each owner inode check and page transfer in a single request', () => {
  const { owner, fs } = setup();
  const layout = createGuestLayout('/home/project', '/workspace/tree');
  fs.mkdirSync(layout.projectRoot, { recursive: true });
  const path = '/home/project/app.db';
  const calls: string[] = [];
  const { ring } = createSabRing();
  const caller = owner.attach(ring, { callerPid: 7 });
  const control = sqliteControl(
    sqliteCall({
      call(method, payload) {
        calls.push(method);
        return owner.dispatch({ method, payload }, caller);
      },
      callBinary(method, payload) {
        calls.push(method);
        return owner.dispatch({ method, payload, binary: true }, caller);
      },
    }),
    layout,
  );
  const id = control({ ...open, path });
  calls.length = 0;
  const data = new Uint8Array(4096).fill(91);
  expect(control({ op: 'write', path, id, data, offset: 4096 })).toBe(8192);
  expect(calls).toEqual(['sqlite.file']);
  expect(control({ op: 'read', path, id, length: 4096, offset: 4096 })).toEqual(data);
  expect(calls).toEqual(['sqlite.file', 'sqlite.file']);
  expect(fs.readFileRangeSync('/workspace/tree/app.db', 4096, 4096)).toEqual(data);
  owner.detach(ring);
  owner.detachAll();
});

it('without isolation: calls come as the child above; the process that asks takes its locks with it', () => {
  const fs = new MemoryFsSync();
  const owner = new SyncRpcDispatcher();
  const ends = { parent: new AbortController(), child: new AbortController() };
  type Process = keyof typeof ends;
  installSqliteOwner(
    owner,
    () => fs,
    undefined,
    (caller) => ends[caller as Process].signal,
  );
  const above = owner.attach(createSabRing().ring);
  const api = {
    call: (method: string, payload: unknown) => owner.dispatch({ method, payload }, above),
    callBinary: (method: string, payload: Uint8Array) =>
      owner.dispatch({ binary: true, method, payload }, above),
  };
  const of = (caller: Process) => sqliteControl(sqliteCall(api), undefined, caller);
  const [parent, child] = [of('parent'), of('child')];
  const [mine, its] = [parent(open), child(open)];
  const lock = (id: number, level: number) => ({ op: 'lock', id, path, level }) as const;
  for (const level of [1, 2]) expect(child(lock(its, level))).toBe(0);
  child({ op: 'write', id: its, path, offset: 0, data: Uint8Array.of(7) });
  expect(parent(lock(mine, 1))).toBe(0);
  expect(parent(lock(mine, 2))).toBe(5);
  expect(() => parent(lock(its, 4))).toThrow('Unknown SQLite file');
  ends.child.abort();
  expect(parent(lock(mine, 2))).toBe(0);
  expect([...parent({ op: 'read', id: mine, path, offset: 0, length: 1 })]).toEqual([7]);
  expect(() => child({ op: 'size', id: its, path })).toThrow('SQLite caller has exited');
});
