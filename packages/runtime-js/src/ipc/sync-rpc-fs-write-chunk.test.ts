/**
 * `fs.writeChunk` (a whole-file write from a realm over the sync bridge) as a binary request: the real
 * `SyncRpcClient`, SAB ring, dispatcher, owner handler and store, one exchange per piece. The owner
 * ends up with exactly the bytes, mode and errors a direct store write gives, on the direct route and
 * relayed through a parent's own `SyncRpcFsSync` (nested `worker_threads`).
 */
import { SabRing, SyncRpcClient, SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installRuntimeJsFsHandlers } from './fs-handlers.ts';
import { FS_METHODS, FS_RPC_CHUNK, decodeFsWriteChunkRequest } from './fs-rpc-protocol.ts';
import { SyncRpcFsSync } from './sync-rpc-fs.ts';

interface Sent {
  readonly method: string;
  readonly frame: Uint8Array;
}

const dispatchers: SyncRpcDispatcher[] = [];

beforeEach(() => {
  // `SyncRpcClient` lives in a Worker realm; its probe wants these.
  vi.stubGlobal('WorkerGlobalScope', function WorkerGlobalScope() {});
  vi.stubGlobal('postMessage', () => {});
});

afterEach(() => {
  for (const dispatcher of dispatchers.splice(0)) dispatcher.detachAll();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * A realm's `SyncRpcFsSync` over a real ring to `store`'s handlers. The owner pumps the request as it
 * lands (a synchronous handler answers at once); `between` runs after each exchange.
 */
function realm(
  store: () => FsSync,
  opts: { guard?: VfsMutationGuard; between?: (method: string) => void } = {},
) {
  const dispatcher = new SyncRpcDispatcher({ pollIntervalMs: 60_000 });
  dispatchers.push(dispatcher);
  installRuntimeJsFsHandlers(dispatcher, store, opts.guard);
  const { sab, ring } = createSabRing();
  const callerRing = SabRing.attach(sab, ring.payloadCapacity);
  dispatcher.attach(ring);
  const sent: Sent[] = [];
  const write = callerRing.writeRequest.bind(callerRing);
  callerRing.writeRequest = (frame: Uint8Array) => {
    write(frame);
    dispatcher.pumpOnce(ring);
  };
  const client = new SyncRpcClient(callerRing);
  const remote = new SyncRpcFsSync(
    (m, payload) => {
      try {
        return client.call(m, payload);
      } finally {
        opts.between?.(m);
      }
    },
    (m, payload) => {
      sent.push({ method: m, frame: payload.slice() });
      try {
        return client.callBinary(m, payload);
      } finally {
        opts.between?.(m);
      }
    },
  );
  return { remote, sent };
}

/** Every byte value, shifted by `salt`; no two `FS_RPC_CHUNK` pieces alike, so a piece sent twice shows. */
const pattern = (size: number, salt = 0): Uint8Array =>
  Uint8Array.from({ length: size }, (_, i) => (i * 7 + Math.floor(i / 251) + salt + 0x80) % 256);

const chunks = (sent: readonly Sent[]) =>
  sent
    .filter((s) => s.method === FS_METHODS.writeChunk)
    .map((s) => {
      const { path, truncate, mode, data } = decodeFsWriteChunkRequest(s.frame);
      return { path, truncate, mode, bytes: data.byteLength };
    });

/** The store's own answer to the same write: what the owner served before the request went binary. */
function oracle(setup: (fs: MemoryFsSync) => void, write: (fs: FsSync) => void) {
  const fs = new MemoryFsSync();
  setup(fs);
  try {
    write(fs);
  } catch (error) {
    return { error: error as VfsError, fs };
  }
  return { error: undefined, fs };
}

function errorOf(write: () => void): VfsError {
  try {
    write();
  } catch (error) {
    return error as VfsError;
  }
  throw new Error('expected the write to fail');
}

/** A path whose UTF-8 is longer than its UTF-16; it crosses as a JSON string. */
const PATH = '/d/fé文😸';
const PATH_BYTES = new TextEncoder().encode(JSON.stringify(PATH)).byteLength;

const SIZES: ReadonlyArray<readonly [string, number]> = [
  ['0 bytes', 0],
  ['1 byte', 1],
  ['one chunk less a byte', FS_RPC_CHUNK - 1],
  ['exactly one chunk', FS_RPC_CHUNK],
  ['one chunk and a byte', FS_RPC_CHUNK + 1],
  ['many chunks', 3 * FS_RPC_CHUNK + 7],
];

describe('fs.writeChunk: a whole-file write crosses as binary pieces', () => {
  it.each(SIZES)('%s: the owner holds exactly the bytes, one piece per chunk', (_label, size) => {
    const owner = new MemoryFsSync();
    owner.mkdirSync('/d', { recursive: true });
    owner.writeFileSync(PATH, pattern(2 * FS_RPC_CHUNK + 3, 9));
    const { remote, sent } = realm(() => owner);
    const data = pattern(size);

    remote.writeFileSync(PATH, data, 0o640);

    expect(Array.from(owner.readFileBytesSync(PATH))).toEqual(Array.from(data));
    const pieces = Math.max(1, Math.ceil(size / FS_RPC_CHUNK));
    expect(sent.map((s) => s.method)).toEqual(Array(pieces).fill(FS_METHODS.writeChunk));
    expect(chunks(sent)).toEqual(
      Array.from({ length: pieces }, (_, i) => ({
        path: PATH,
        truncate: i === 0,
        mode: i === 0 ? 0o640 : undefined,
        bytes: Math.min(FS_RPC_CHUNK, size - i * FS_RPC_CHUNK),
      })),
    );
    // Header + path + the piece's bytes: no base64.
    for (const s of sent)
      expect(s.frame.byteLength).toBe(
        12 + PATH_BYTES + decodeFsWriteChunkRequest(s.frame).data.byteLength,
      );
  });

  it.each([
    ['no mode', undefined],
    ['mode 0', 0],
    ['mode 0o755', 0o755],
    ['a file-type mode', 0o100644],
  ])('creates a file with %s as the store does', (_label, mode) => {
    const owner = new MemoryFsSync();
    const { remote } = realm(() => owner);
    const data = pattern(FS_RPC_CHUNK + 5);
    remote.writeFileSync('/new', data, mode);
    const expected = oracle(
      () => {},
      (fs) => fs.writeFileSync('/new', data, mode),
    ).fs;
    expect(owner.statSync('/new').mode).toBe(expected.statSync('/new').mode);
    expect(Array.from(owner.readFileBytesSync('/new'))).toEqual(Array.from(data));
  });

  it("the caller's buffer stays its own: attached, unchanged, a later change not the owner's", () => {
    const owner = new MemoryFsSync();
    const { remote } = realm(() => owner);
    const backing = pattern(FS_RPC_CHUNK + 64);
    // A view into a larger buffer: only its own bytes cross.
    const view = backing.subarray(16, 16 + FS_RPC_CHUNK + 8);
    const before = Array.from(view);
    remote.writeFileSync('/f', view);
    expect(view.byteLength).toBe(FS_RPC_CHUNK + 8);
    expect(Array.from(view)).toEqual(before);
    backing.fill(0);
    expect(Array.from(owner.readFileBytesSync('/f'))).toEqual(before);
  });

  it('bytes in a SharedArrayBuffer cross as they are', () => {
    const owner = new MemoryFsSync();
    const { remote } = realm(() => owner);
    const shared = new Uint8Array(new SharedArrayBuffer(FS_RPC_CHUNK + 3));
    shared.set(pattern(FS_RPC_CHUNK + 3));
    remote.writeFileSync('/f', shared);
    expect(Array.from(owner.readFileBytesSync('/f'))).toEqual(Array.from(shared));
  });

  it('a detached buffer reads as no bytes: one empty piece, the file emptied', () => {
    const owner = new MemoryFsSync();
    owner.writeFileSync('/f', pattern(10));
    const { remote, sent } = realm(() => owner);
    const data = pattern(10);
    structuredClone(data.buffer, { transfer: [data.buffer] });
    remote.writeFileSync('/f', data);
    expect(owner.readFileBytesSync('/f').byteLength).toBe(0);
    expect(chunks(sent)).toEqual([{ path: '/f', truncate: true, mode: undefined, bytes: 0 }]);
  });

  it('each piece is one guarded write of its path, in order', () => {
    const owner = new MemoryFsSync();
    const intents: unknown[] = [];
    const { remote } = realm(() => owner, {
      guard: (batch, apply) => {
        intents.push(...batch);
        return apply();
      },
    });
    remote.writeFileSync('/f', pattern(2 * FS_RPC_CHUNK + 1));
    expect(intents).toEqual(Array(3).fill({ kind: 'write', path: '/f' }));
  });
});

describe('fs.writeChunk errors: the store’s code and message, the file as the store left it', () => {
  it.each([
    ['a missing parent', '/missing/f', ENOENT_SETUP],
    ['a directory', '/dir', DIR_SETUP],
    ['a file as parent', '/file/f', FILE_SETUP],
  ])('the first piece onto %s', (_label, path, setup) => {
    const owner = new MemoryFsSync();
    setup(owner);
    const { remote } = realm(() => owner);
    const data = pattern(5);
    const got = errorOf(() => remote.writeFileSync(path, data));
    const { error } = oracle(setup, (fs) => fs.writeFileSync(path, data));
    expect(got).toBeInstanceOf(VfsError);
    expect({ code: got.code, message: got.message, path: got.path }).toEqual({
      code: error?.code,
      message: error?.message,
      path: error?.path,
    });
  });

  it('the parent removed after the first piece: the next one is ENOENT, nothing after it', () => {
    const owner = new MemoryFsSync();
    owner.mkdirSync('/d', {});
    let pieces = 0;
    const { remote, sent } = realm(() => owner, {
      between: (method) => {
        if (method === FS_METHODS.writeChunk && ++pieces === 1)
          owner.rmSync('/d', { recursive: true });
      },
    });
    const got = errorOf(() => remote.writeFileSync('/d/f', pattern(3 * FS_RPC_CHUNK)));
    const { error } = oracle(
      () => {},
      (fs) => fs.writeFileSync('/d/f', pattern(1)),
    );
    expect({ code: got.code, message: got.message }).toEqual({
      code: error?.code,
      message: error?.message,
    });
    expect(chunks(sent).map((c) => c.truncate)).toEqual([true, false]);
    expect(owner.existsSync('/d')).toBe(false);
  });

  it('a refused later piece (EROFS from the owner guard): its error, the file holds the pieces before it', () => {
    const owner = new MemoryFsSync();
    let writes = 0;
    const { remote, sent } = realm(() => owner, {
      guard: (_batch, apply) => {
        if (++writes === 2)
          throw new VfsError('EROFS', '/f', 'EROFS: read-only file system, write');
        return apply();
      },
    });
    const data = pattern(3 * FS_RPC_CHUNK);
    const got = errorOf(() => remote.writeFileSync('/f', data));
    expect(got).toBeInstanceOf(VfsError);
    expect({ code: got.code, message: got.message, path: got.path }).toEqual({
      code: 'EROFS',
      message: 'EROFS: read-only file system, write',
      path: '/f',
    });
    expect(sent).toHaveLength(2);
    expect(Array.from(owner.readFileBytesSync('/f'))).toEqual(
      Array.from(data.subarray(0, FS_RPC_CHUNK)),
    );
  });
});

describe('fs.writeChunk relayed through a parent (nested worker_threads)', () => {
  /** Owner store ← the parent's own `SyncRpcFsSync` serving its child ← the child. */
  function chain(owner: MemoryFsSync, between?: (method: string) => void) {
    const parent = realm(() => owner, { between });
    const child = realm(() => parent.remote);
    return { toOwner: parent.sent, toParent: child.sent, child: child.remote };
  }

  it.each(SIZES)('%s: the owner holds exactly the bytes', (_label, size) => {
    const owner = new MemoryFsSync();
    owner.writeFileSync('/f', pattern(2 * FS_RPC_CHUNK + 3, 9));
    const { child, toParent, toOwner } = chain(owner);
    const data = pattern(size, 3);
    child.writeFileSync('/f', data, 0o600);
    expect(Array.from(owner.readFileBytesSync('/f'))).toEqual(Array.from(data));
    const pieces = Math.max(1, Math.ceil(size / FS_RPC_CHUNK));
    expect(toParent.map((s) => s.method)).toEqual(Array(pieces).fill(FS_METHODS.writeChunk));
    // The parent re-sends the first piece whole; each later one as an append to the file it wrote.
    expect(toOwner.map((s) => s.method)).toEqual([
      FS_METHODS.writeChunk,
      ...Array(pieces - 1)
        .fill([FS_METHODS.exists, FS_METHODS.writeRange])
        .flat(),
    ]);
    expect(chunks(toOwner)).toEqual([
      { path: '/f', truncate: true, mode: 0o600, bytes: Math.min(size, FS_RPC_CHUNK) },
    ]);
  });

  it("a mid-file ENOENT reaches the child with the owner store's code and message", () => {
    const owner = new MemoryFsSync();
    owner.mkdirSync('/d', {});
    let pieces = 0;
    const { child } = chain(owner, (method) => {
      if (method === FS_METHODS.writeChunk && ++pieces === 1)
        owner.rmSync('/d', { recursive: true });
    });
    const got = errorOf(() => child.writeFileSync('/d/f', pattern(2 * FS_RPC_CHUNK)));
    const { error } = oracle(
      () => {},
      (fs) => fs.writeFileSync('/d/f', pattern(1)),
    );
    expect(got).toBeInstanceOf(VfsError);
    expect({ code: got.code, message: got.message }).toEqual({
      code: error?.code,
      message: error?.message,
    });
  });
});

describe('fs.writeChunk: a path with a lone surrogate names the file rename and rm name (JSON requests)', () => {
  // An emoji cut in half: the write reaches the same name a later rename asks for (as the JSON request did).
  const CUT = '/tmp😸'.slice(0, -1);

  // Relayed, a later piece goes on as `fs.exists` + `fs.writeRange` (UTF-8 paths, as on main):
  // `backlog/runtime-js/fs-path-lone-surrogate-not-node`; one piece here.
  it.each([
    ['direct', (owner: MemoryFsSync) => realm(() => owner).remote, FS_RPC_CHUNK + 9],
    ['relayed', (owner: MemoryFsSync) => realm(() => realm(() => owner).remote).remote, 9],
  ])('%s: stage, rename in, overwrite, rename out: the new bytes', (_label, remoteOf, size) => {
    const owner = new MemoryFsSync();
    const remote = remoteOf(owner);
    const data = pattern(size);
    remote.writeFileSync('/stage', new TextEncoder().encode('old'));
    remote.renameSync('/stage', CUT);
    remote.writeFileSync(CUT, data);
    remote.renameSync(CUT, '/save');
    expect(Array.from(owner.readFileBytesSync('/save'))).toEqual(Array.from(data));
    expect(owner.readdirSync('/').map((e) => e.name)).toEqual(['save']);
  });
});

describe('fs.writeChunk frame validation', () => {
  it.each([
    ['a short header', new Uint8Array(11), /12-byte header/],
    ['a path past the payload', frame(Number.NaN, 99, '/f'), /overruns/],
    ['a piece over FS_RPC_CHUNK', frame(-1, 2, '/f', FS_RPC_CHUNK + 1), /FS_RPC_CHUNK/],
    ['a path not UTF-8', frame(-1, 1, '\u0000', 0, 0xff), /UTF-8/],
    ['a path not a JSON string', frame(-1, 2, '/f'), /JSON string/],
    ['head -2', frame(-2, 2, '/f'), /head/],
    ['head 1.5', frame(1.5, 2, '/f'), /head/],
    ['head Infinity', frame(Number.POSITIVE_INFINITY, 2, '/f'), /head/],
    ['head 2^32', frame(2 ** 32, 2, '/f'), /head/],
  ])('rejects %s before the store is touched', (_label, payload, message) => {
    const owner = new MemoryFsSync();
    const write = vi.spyOn(owner, 'writeFileSync');
    const range = vi.spyOn(owner, 'writeFileRangeSync');
    const dispatcher = new SyncRpcDispatcher({ pollIntervalMs: 60_000 });
    installRuntimeJsFsHandlers(dispatcher, () => owner);
    expect(() =>
      dispatcher.dispatch({ method: FS_METHODS.writeChunk, binary: true, payload }),
    ).toThrow(message);
    expect([write.mock.calls.length, range.mock.calls.length]).toEqual([0, 0]);
  });

  // `fs.writeChunk` is binary only: a JSON request skips the body decoder and is refused before the
  // guard, as main's JSON handler refused a malformed one.
  it.each([
    [
      'the old JSON shape {path, b64, truncate}',
      { path: '/f', b64: 'QUJD', offset: 0, truncate: true },
    ],
    [
      'a path not a string',
      { path: 5, truncate: true, mode: undefined, data: new Uint8Array([9]) },
    ],
    ['data not bytes', { path: '/f', truncate: true, mode: undefined, data: [9] }],
    [
      'truncate not a boolean',
      { path: '/f', truncate: 1, mode: undefined, data: new Uint8Array([9]) },
    ],
    ['mode not a number', { path: '/f', truncate: true, mode: '644', data: new Uint8Array([9]) }],
  ])('refuses a JSON request with %s: TypeError, guard and file untouched', (_label, payload) => {
    const owner = new MemoryFsSync();
    owner.writeFileSync('/f', new Uint8Array([1, 2, 3]));
    const intents: unknown[] = [];
    const dispatcher = new SyncRpcDispatcher({ pollIntervalMs: 60_000 });
    installRuntimeJsFsHandlers(
      dispatcher,
      () => owner,
      (batch, apply) => {
        intents.push(...batch);
        return apply();
      },
    );
    expect(() => dispatcher.dispatch({ method: FS_METHODS.writeChunk, payload })).toThrow(
      TypeError,
    );
    expect(intents).toEqual([]);
    expect(Array.from(owner.readFileBytesSync('/f'))).toEqual([1, 2, 3]);
  });
});

/** A raw `fs.writeChunk` body; `pathByte` replaces the path's first byte. */
function frame(head: number, pathLength: number, path: string, size = 0, pathByte?: number) {
  const pathBytes = new TextEncoder().encode(path);
  const out = new Uint8Array(12 + pathBytes.length + size);
  const view = new DataView(out.buffer);
  view.setFloat64(0, head, true);
  view.setUint32(8, pathLength, true);
  out.set(pathBytes, 12);
  if (pathByte !== undefined) out[12] = pathByte;
  return out;
}

function ENOENT_SETUP(_fs: MemoryFsSync): void {}
function DIR_SETUP(fs: MemoryFsSync): void {
  fs.mkdirSync('/dir', {});
}
function FILE_SETUP(fs: MemoryFsSync): void {
  fs.writeFileSync('/file', new Uint8Array([1]));
}
