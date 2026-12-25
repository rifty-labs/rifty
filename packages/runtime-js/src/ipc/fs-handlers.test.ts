import {
  SabRing,
  type SyncRpcCallerContext,
  SyncRpcDispatcher,
  createSabRing,
  decodeReply,
  encodeBinaryRequest,
} from '@riftydev/kernel';
import type { VfsMutationGuard, VfsMutationIntent } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { installRuntimeJsFsHandlers } from './fs-handlers.ts';
import {
  FS_METHODS,
  FS_RPC_CHUNK,
  decodeFsWriteChunkRequest,
  encodeFsWriteChunkRequest,
} from './fs-rpc-protocol.ts';

/** An `fs.writeChunk` piece (the first, else a later one) as the owner handler receives it. */
const firstChunk = (path: string, bytes: Uint8Array, first = true) =>
  decodeFsWriteChunkRequest(encodeFsWriteChunkRequest(path, bytes, first, undefined));

/** Collect registered handlers into a map by driving a fake dispatcher. */
function handlersOf(vfs: MemoryFsSync, guard?: VfsMutationGuard) {
  const table = new Map<
    string,
    (p: unknown, caller?: SyncRpcCallerContext) => unknown | Promise<unknown>
  >();
  installRuntimeJsFsHandlers(
    { register: (m: string, h: (p: unknown) => unknown) => table.set(m, h) } as never,
    () => vfs,
    guard,
  );
  return table;
}

describe('installRuntimeJsFsHandlers', () => {
  it('serves stat/exists/write/read round-trip', async () => {
    const vfs = new MemoryFsSync();
    const t = handlersOf(vfs);
    const write = t.get(FS_METHODS.writeChunk)!(
      firstChunk('/a.txt', new TextEncoder().encode('hi')),
    );
    expect(write).toBeNull();
    expect(await t.get(FS_METHODS.exists)!({ path: '/a.txt' })).toBe(true);
    expect(((await t.get(FS_METHODS.stat)!({ path: '/a.txt' })) as { size?: number }).size).toBe(2);
    const bytes = (await t.get(FS_METHODS.readChunk)!({
      path: '/a.txt',
      offset: 0,
      length: FS_RPC_CHUNK,
    })) as Uint8Array;
    expect(new TextDecoder().decode(bytes)).toBe('hi');
  });

  it('readChunk returns a ranged slice and empty at EOF', async () => {
    const vfs = new MemoryFsSync();
    const big = new Uint8Array(FS_RPC_CHUNK + 10).fill(7);
    const write = handlersOf(vfs).get(FS_METHODS.writeChunk)!;
    await write(firstChunk('/b.bin', big.subarray(0, FS_RPC_CHUNK)));
    await write(firstChunk('/b.bin', big.subarray(FS_RPC_CHUNK), false));
    const t = handlersOf(vfs);
    const c0 = (await t.get(FS_METHODS.readChunk)!({
      path: '/b.bin',
      offset: 0,
      length: FS_RPC_CHUNK,
    })) as Uint8Array;
    const c1 = (await t.get(FS_METHODS.readChunk)!({
      path: '/b.bin',
      offset: FS_RPC_CHUNK,
      length: FS_RPC_CHUNK,
    })) as Uint8Array;
    const cEnd = (await t.get(FS_METHODS.readChunk)!({
      path: '/b.bin',
      offset: FS_RPC_CHUNK + 10,
      length: FS_RPC_CHUNK,
    })) as Uint8Array;
    expect(c0.length).toBe(FS_RPC_CHUNK);
    expect(c1.length).toBe(10);
    expect(cEnd.length).toBe(0);
  });

  it('propagates ENOENT with code', async () => {
    const t = handlersOf(new MemoryFsSync());
    // stat handler is sync — throws directly (not a rejected Promise)
    expect(() => t.get(FS_METHODS.stat)!({ path: '/missing' })).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
    expect(await t.get(FS_METHODS.statOrNull)!({ path: '/missing' })).toBeNull();
  });

  it('describes every byte/tree mutation once without copying handler behavior', () => {
    const vfs = new MemoryFsSync();
    vfs.writeFileSync('/remove.txt', new Uint8Array([1]));
    vfs.writeFileSync('/rename.txt', new Uint8Array([2]));
    vfs.writeFileSync('/copy.txt', new Uint8Array([3]));
    vfs.mkdirSync('/copy-tree', { recursive: true });
    vfs.writeFileSync('/copy-tree/a.txt', new Uint8Array([4]));
    const mutations: VfsMutationIntent[] = [];
    const handlers = handlersOf(vfs, (intents, apply) => {
      mutations.push(...intents);
      return apply();
    });

    expect(
      handlers.get(FS_METHODS.writeChunk)!(firstChunk('/written.txt', new Uint8Array([5]))),
    ).toBeNull();
    expect(handlers.get(FS_METHODS.mkdir)!({ path: '/made', recursive: false })).toBeNull();
    expect(
      handlers.get(FS_METHODS.rm)!({ path: '/remove.txt', recursive: false, force: false }),
    ).toBeNull();
    expect(
      handlers.get(FS_METHODS.rename)!({ src: '/rename.txt', dst: '/renamed.txt' }),
    ).toBeNull();
    expect(handlers.get(FS_METHODS.copyFile)!({ src: '/copy.txt', dst: '/copied.txt' })).toBeNull();
    expect(
      handlers.get(FS_METHODS.cp)!({ src: '/copy-tree', dst: '/copied-tree', recursive: true }),
    ).toBeNull();
    expect(
      handlers.get(FS_METHODS.utimes)!({ path: '/written.txt', atimeMs: 1, mtimeMs: 2 }),
    ).toBeNull();

    expect(mutations).toEqual([
      { kind: 'write', path: '/written.txt' },
      { kind: 'mkdir', path: '/made' },
      { kind: 'rm', path: '/remove.txt' },
      { kind: 'rename', sourcePath: '/rename.txt', targetPath: '/renamed.txt' },
      { kind: 'copy', sourcePath: '/copy.txt', targetPath: '/copied.txt' },
      { kind: 'copy', sourcePath: '/copy-tree', targetPath: '/copied-tree' },
      { kind: 'utimes', path: '/written.txt' },
    ]);
  });

  // The caller blocks in the call, so only its end gets here first: a thread's `terminate()`.
  it.each([
    [FS_METHODS.writeChunk, firstChunk('/f', new Uint8Array([9]))],
    [FS_METHODS.writeRange, { path: '/f', position: 0, data: new Uint8Array([9]) }],
    [FS_METHODS.mkdir, { path: '/new' }],
    [FS_METHODS.rm, { path: '/f' }],
    [FS_METHODS.rename, { src: '/f', dst: '/new' }],
    [FS_METHODS.utimes, { path: '/f', atimeMs: 1, mtimeMs: 1 }],
    [FS_METHODS.lutimes, { path: '/f', atimeMs: 1, mtimeMs: 1 }],
    [FS_METHODS.copyFile, { src: '/f', dst: '/new' }],
    [FS_METHODS.cp, { src: '/f', dst: '/new' }],
    [FS_METHODS.symlink, { target: '/f', path: '/new' }],
    [FS_METHODS.chmod, { path: '/f', mode: 0o600 }],
  ])(
    '%s waiting for its turn changes nothing once its caller has ended',
    async (method, payload) => {
      const vfs = new MemoryFsSync();
      vfs.writeFileSync('/f', new Uint8Array([1, 2]));
      const look = () => [vfs.readdirSync('/'), vfs.statSync('/f'), vfs.readFileBytesSync('/f')];
      const before = look();
      let turn = (): void => {};
      const waiting = new Promise<void>((resolve) => {
        turn = resolve;
      });
      const table = handlersOf(vfs, async (_intents, apply) => {
        await waiting;
        return apply();
      });
      const caller = new AbortController();
      const reply = table.get(method)!(payload, { detached: caller.signal });
      caller.abort();
      turn();
      await expect(reply).rejects.toThrow(/aborted/);
      expect(look()).toEqual(before);
    },
  );

  it('holds a real dispatcher reply until an async mutation guard applies', async () => {
    const vfs = new MemoryFsSync();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispatcher = new SyncRpcDispatcher({ pollIntervalMs: 60_000 });
    installRuntimeJsFsHandlers(
      dispatcher,
      () => vfs,
      async (intents, apply) => {
        expect(intents).toEqual([{ kind: 'write', path: '/guarded.txt' }]);
        await gate;
        return apply();
      },
    );
    const { sab, ring } = createSabRing({ payloadCapacity: 512 });
    const caller = SabRing.attach(sab, 512);
    caller.writeRequest(
      encodeBinaryRequest(
        FS_METHODS.writeChunk,
        encodeFsWriteChunkRequest('/guarded.txt', new Uint8Array([7]), true, undefined),
      ),
    );

    dispatcher.pumpOnce(ring);
    await Promise.resolve();
    expect(vfs.existsSync('/guarded.txt')).toBe(false);

    release();
    expect(decodeReply(await caller.waitReplyAsync(5_000))).toEqual({ ok: true, value: null });
    expect(vfs.readFileBytesSync('/guarded.txt')).toEqual(new Uint8Array([7]));
  });
});
