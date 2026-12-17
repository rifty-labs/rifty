import { SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import type { VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { installSqliteOwner, installSqliteRelay, sqliteControl } from './sqlite-owner.ts';

function connect(dispatcher: SyncRpcDispatcher) {
  const { ring } = createSabRing();
  const caller = dispatcher.attach(ring, { callerPid: 7 });
  const call = (method: string, payload: unknown) =>
    dispatcher.dispatch({ method, payload }, caller);
  return { control: sqliteControl(call), call, kill: () => dispatcher.detach(ring) };
}

function setup(guard?: VfsMutationGuard) {
  const fs = new MemoryFsSync();
  const owner = new SyncRpcDispatcher();
  installSqliteOwner(owner, fs, guard);
  return { fs, owner };
}

const path = '/app.db';
const open = { op: 'open', path, create: true, exclusive: false } as const;

it('one table for direct and nested callers with the same pid, including failed upgrades', () => {
  const { owner } = setup();
  const a = connect(owner);
  const relay = new SyncRpcDispatcher();
  installSqliteRelay(relay, a.call);
  const b = connect(relay);
  const c = connect(relay);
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
  a.kill(); // The whole subtree disappears, including c's live reservation.
  expect(d.control(lock(u, 1))).toBe(0);
  expect(d.control(lock(u, 4))).toBe(0);
  d.kill();
  relay.detachAll();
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
  const first = a.control(open);
  const second = b.control(open);
  pending.shift()?.();
  await first;
  fs.writeFileRangeSync(path, new Uint8Array([1, 2, 3]), 0);
  pending.shift()?.();
  expect(await second).not.toBe(await first);
  expect([...fs.readFileBytesSync(path)]).toEqual([1, 2, 3]);
  const late = a.control({ ...open, path: '/late' });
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
