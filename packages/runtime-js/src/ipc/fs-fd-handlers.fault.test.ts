/**
 * ADR-0645, a guest's open files at their owner: the table is the guest's attachment. A file with no name
 * lives while a guest holds it, and no longer: a close, an exit and a kill release it.
 */
import type { SyncRpcCallerContext } from '@riftydev/kernel';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync, layeredFile } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { installRuntimeJsFsHandlers } from './fs-handlers.ts';
import { openNoCoiChildRoute, setNoCoiChildTransport } from './no-coi-child-transport.ts';
import { createTestSyncRpcFs } from './sync-rpc-fs-test-api.ts';
import type { SyncRpcFsSync } from './sync-rpc-fs.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

type Handler = (payload: unknown, caller?: SyncRpcCallerContext) => unknown;

/** A store served to guests; `held`: the paths of its files opened and not closed. */
function owner(store: FsSync, guard?: VfsMutationGuard) {
  const held: string[] = [];
  const counted = new Proxy(store, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key !== 'openFileSync') return typeof value === 'function' ? value.bind(target) : value;
      return (path: string) => {
        const file = layeredFile(target.openFileSync(path), {});
        held.push(path);
        return {
          ...file,
          closeSync: () => {
            held.splice(held.indexOf(path), 1);
            file.closeSync();
          },
        };
      };
    },
  });
  const handlers = new Map<string, Handler>();
  installRuntimeJsFsHandlers(
    { register: (method: string, handler: Handler) => handlers.set(method, handler) } as never,
    () => counted,
    guard,
  );
  const calls: string[] = [];
  /** One more guest, its attachment ended by `end`. */
  const guest = () => {
    const lifetime = new AbortController();
    const caller: SyncRpcCallerContext = { callerPid: 1, detached: lifetime.signal };
    const call = (method: string, payload: unknown) => {
      calls.push(method);
      return (handlers.get(method) as Handler)(payload, caller);
    };
    return { fs: createTestSyncRpcFs(call) as SyncRpcFsSync, call, end: () => lifetime.abort() };
  };
  return { held, calls, guest };
}

function seeded(): MemoryFsSync {
  const store = new MemoryFsSync();
  store.writeFileSync('/a', bytes('AAAA'));
  return store;
}

describe('a guest’s open files at the owner', () => {
  it('are the files: unlinked, replaced, renamed; a close costs no exchange and goes with the next open', () => {
    const store = seeded();
    const { held, calls, guest } = owner(store);
    const { fs } = guest();
    const f = fs.openFileSync('/a');
    fs.rmSync('/a', {});
    fs.writeFileSync('/a', bytes('other'));
    f.writeRangeSync(bytes('zz'), 1);
    expect([text(f.readRangeSync(0, 9)), f.pathSync(), f.statSync().nlink]).toEqual([
      'AzzA',
      null,
      0,
    ]);
    f.truncateSync(1);
    f.utimes(1000, 2000);
    f.chmodSync(0o600);
    const st = f.statSync();
    expect([
      st.size,
      st.mtime,
      (st.mode ?? 0) & 0o777,
      text(store.readFileBytesSync('/a')),
    ]).toEqual([1, 2000, 0o600, 'other']);
    calls.length = 0;
    f.closeSync();
    expect([calls, held]).toEqual([[], ['/a']]);
    const next = fs.openFileSync('/a');
    expect([calls, held, text(next.readRangeSync(0, 9))]).toEqual([
      ['fs.open', 'fs.fdRead'],
      ['/a'],
      'other',
    ]);
    // An open that finds nothing takes the closed ones along too.
    next.closeSync();
    expect(() => fs.openFileSync('/none')).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    expect(held).toEqual([]);
  });

  it('closed in any number: an open takes along what fits one request, the next ones the rest', () => {
    const { held, guest } = owner(seeded());
    const g = guest();
    const files = Array.from({ length: 25_000 }, () => g.fs.openFileSync('/a'));
    for (const f of files) f.closeSync();
    const left = [1, 2, 3].map(() => {
      g.fs.openFileSync('/a');
      return held.length;
    });
    expect(left).toEqual([15_001, 5_002, 3]);
  });

  it('close with the guest’s end, each guest’s its own; a call after it opens nothing', () => {
    const { held, guest } = owner(seeded());
    const [one, two] = [guest(), guest()];
    one.fs.openFileSync('/a');
    one.fs.openFileSync('/a');
    const kept = two.fs.openFileSync('/a');
    one.end();
    expect(held).toEqual(['/a']);
    expect(text(kept.readRangeSync(0, 4))).toBe('AAAA');
    expect(() => one.fs.openFileSync('/a')).toThrow();
    expect(held).toEqual(['/a']);
    two.end();
    expect(held).toEqual([]);
  });

  it('are not another guest’s, whatever id it names', () => {
    const { held, guest } = owner(seeded());
    const [one, two] = [guest(), guest()];
    const { id } = one.call('fs.open', { path: '/a', closed: [] }) as { id: number };
    expect(() => two.call('fs.fd', { id, op: 'truncate', size: 0 })).toThrow('no open file');
    two.call('fs.open', { path: '/a', closed: [id] });
    expect(held).toEqual(['/a', '/a']);
    expect((one.call('fs.fd', { id, op: 'stat' }) as { size: number }).size).toBe(4);
  });

  it('under a nested guest: its end releases the file at the relay’s next open, the relay’s end at once', () => {
    const store = seeded();
    const top = owner(store);
    const relay = top.guest();
    const nested = owner(relay.fs);
    const [one, two] = [nested.guest(), nested.guest()];
    const f = one.fs.openFileSync('/a');
    two.fs.openFileSync('/a');
    store.rmSync('/a', {});
    f.writeRangeSync(bytes('zz'), null);
    expect(text(f.readRangeSync(0, 9))).toBe('AAAAzz');
    one.end();
    expect([nested.held, top.held]).toEqual([['/a'], ['/a', '/a']]);
    store.writeFileSync('/b', bytes('b'));
    two.fs.openFileSync('/b');
    expect(top.held).toEqual(['/a', '/b']);
    relay.end();
    expect(top.held).toEqual([]);
  });

  it('no-COI: end with the route of the top child', () => {
    setNoCoiChildTransport({ endpoint: 'https://h/rifty/c', workerUrl: 'https://h/w.js' });
    const route = openNoCoiChildRoute(false);
    expect(route.context.detached.aborted).toBe(false);
    route.close();
    expect(route.context.detached.aborted).toBe(true);
  });
});

describe('a change by an open file under the owner’s guard', () => {
  function guarded() {
    const asked: string[] = [];
    let release: (() => void) | undefined;
    const store = seeded();
    const { guest } = owner(store, async (intents, apply) => {
      asked.push(...intents.map((i) => `${i.kind} ${'path' in i ? i.path : ''}`));
      if (release === undefined)
        await new Promise<void>((r) => {
          release = r;
        });
      return apply();
    });
    return { store, asked, guest: guest(), free: () => (release as () => void)() };
  }
  const write = (g: { call: (m: string, p: unknown) => unknown }, id: number) =>
    g.call('fs.fdWrite', { path: String(id), position: 0, data: bytes('zz') });

  it('asks for the path the file has now; a file with no name asks for none', async () => {
    const { store, asked, guest, free } = guarded();
    const { id } = guest.call('fs.open', { path: '/a', closed: [] }) as { id: number };
    store.renameSync('/a', '/b');
    const done = write(guest, id);
    free();
    expect(await done).toBe(2);
    await guest.call('fs.fd', { id, op: 'utimes', atimeMs: 1, mtimeMs: 2 });
    await guest.call('fs.fd', { id, op: 'chmod', mode: 0o600 });
    expect(asked).toEqual(['write /b', 'utimes /b', 'chmod /b']);
    store.rmSync('/b', {});
    expect(write(guest, id)).toBe(2);
    expect(asked).toHaveLength(3);
  });

  it('held while the guest is killed: never applied', async () => {
    const { store, guest, free } = guarded();
    const { id } = guest.call('fs.open', { path: '/a', closed: [] }) as { id: number };
    const done = write(guest, id) as Promise<number>;
    guest.end();
    free();
    await expect(done).rejects.toThrow();
    expect(text(store.readFileBytesSync('/a'))).toBe('AAAA');
  });
});
