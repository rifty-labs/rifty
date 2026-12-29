/**
 * `fs.openForWrite` (ADR-0645): the look, the create or the truncate, and the open are one exchange.
 * Another guest between a guest's exchanges, the owner's guard holding or refusing the change, the store
 * refusing it, the guest's end meanwhile.
 */
import type { SyncRpcCallerContext } from '@riftydev/kernel';
import { type FsSync, type OpenFile, OpfsFsSync, type VfsMutationGuard } from '@riftydev/vfs';
import {
  MemoryFsSync,
  VfsError,
  layeredFile,
  resetSyncMirror,
  setSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from '../builtins/fs.ts';
import { installRuntimeJsFsHandlers } from './fs-handlers.ts';
import type { FsOpenForWrite } from './fs-rpc-protocol.ts';
import { createTestSyncRpcFs } from './sync-rpc-fs-test-api.ts';
import type { SyncRpcFsSync } from './sync-rpc-fs.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const read = (store: FsSync, path: string) =>
  store.existsSync(path) ? new TextDecoder().decode(store.readFileBytesSync(path)) : null;
const code = (run: () => unknown): string => {
  try {
    run();
    return 'ok';
  } catch (error) {
    const { code, syscall } = error as NodeJS.ErrnoException;
    return `${code} ${syscall}`;
  }
};

type Handler = (payload: unknown, caller?: SyncRpcCallerContext) => unknown;
interface Hooks {
  readonly guard?: VfsMutationGuard;
  /** A store call of the owner's: `throw`s to refuse it. */
  readonly store?: (call: string, path: string) => void;
}

/** A store served to guests; `held`: its files opened and not closed. */
function owner({ guard, store: hook }: Hooks = {}) {
  const store = new MemoryFsSync();
  store.mkdirSync('/d', {});
  store.writeFileSync('/f', bytes('OLD'));
  const held: string[] = [];
  const seen = new Proxy<FsSync>(store, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        hook?.(String(key), String(args[0]));
        const reply = Reflect.apply(value, target, args);
        if (key !== 'openFileSync') return reply;
        const path = String(args[0]);
        held.push(path);
        const file = layeredFile(reply as OpenFile, {
          change: (at, _kind, run) => {
            hook?.('change', at);
            return run();
          },
        });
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
    () => seen,
    guard,
  );
  const guest = (between?: (exchange: number) => void) => {
    const lifetime = new AbortController();
    const caller: SyncRpcCallerContext = { callerPid: 1, detached: lifetime.signal };
    let exchanges = 0;
    const call = (method: string, payload: unknown) => {
      // An answer that is an error is an exchange too.
      try {
        return (handlers.get(method) as Handler)(payload, caller);
      } finally {
        between?.(++exchanges);
      }
    };
    const open = (path: string, write: Partial<FsOpenForWrite>) =>
      call('fs.openForWrite', {
        path,
        closed: [],
        write: { create: true, exclusive: false, truncate: false, mode: 0o640, ...write },
      }) as { id: number } | null | Promise<{ id: number } | null>;
    return { fs: createTestSyncRpcFs(call), call, open, end: () => lifetime.abort() };
  };
  return { store, held, guest };
}

afterEach(() => resetSyncMirror());

describe('another guest between any two exchanges of an open', () => {
  /** `openSync` of `path` and one byte by its descriptor; `other` acts after exchange `at`. */
  function opened(path: string, flags: string, at: number, other: (store: FsSync) => void) {
    const { store, guest } = owner();
    setSyncMirror(guest((exchange) => exchange === at && other(store)).fs);
    const answer = code(() => fs.writeSync(fs.openSync(path, flags), 'Z'));
    return { store, answer };
  }

  // Node: the descriptor is the file the open made; the one renamed over its name is not written.
  it.each(['w', 'w+', 'wx+', 'a+'])(
    "'%s' of a new name: a file renamed over it stands",
    (flags) => {
      const rows = [1, 2, 3, 4, 5].map((at) => {
        const { store, answer } = opened('/n', flags, at, (s) => {
          if (!s.existsSync('/n')) return;
          s.writeFileSync('/other', bytes('OTHER'));
          s.renameSync('/other', '/n');
        });
        return `${answer} ${read(store, '/n')}`;
      });
      // After the open, after the write, never between: there are no more exchanges.
      expect(rows).toEqual(['ok OTHER', 'ok OTHER', 'ok Z', 'ok Z', 'ok Z']);
    },
  );

  it.each(['w', 'a', 'w+', 'r+'])("'%s' of a file renamed away meanwhile: no error", (flags) => {
    for (const at of [1, 2, 3]) {
      const { answer } = opened('/f', flags, at, (s) => s.renameSync('/f', '/f.1'));
      expect(`${at} ${answer}`).toBe(`${at} ok`);
    }
  });

  // Two dots within a name are no `..`.
  it.each(['/n', '/[...slug].js'])(
    "'wx' of %s by two guests, the other at any moment of the first's: exactly one makes the file",
    (name) => {
      for (const at of [0, 1, 2, 3, 4, 5]) {
        const { guest } = owner();
        const answers: string[] = [];
        const two = guest().fs;
        const exclusive = (view: FsSync) => {
          setSyncMirror(view);
          answers.push(code(() => fs.closeSync(fs.openSync(name, 'wx'))));
        };
        const one: FsSync = guest((exchange) => {
          if (exchange !== at) return;
          exclusive(two);
          setSyncMirror(one);
        }).fs;
        if (at === 0) exclusive(two);
        exclusive(one);
        if (answers.length === 1) exclusive(two);
        expect([at, answers.sort()]).toEqual([at, ['EEXIST open', 'ok']]);
      }
    },
  );

  // A lock file: `wx` is refused, its holder lets go, another takes it. The refusal is the answer.
  it.each([
    ['held by a third', (s: FsSync) => s.writeFileSync('/dir/lock', bytes('HELD'))],
    ['held as a link', (s: FsSync) => s.symlinkSync('host:123', '/dir/lock')],
    ['in no directory yet', (s: FsSync) => s.rmSync('/dir', { recursive: true })],
  ])("'wx' of a name %s, free and taken by another meanwhile: exactly one has it", (_, before) => {
    const rows: string[] = [];
    for (let freed = 1; freed <= 6; freed++)
      for (let taken = freed; taken <= 7; taken++) {
        const { store, guest } = owner();
        store.mkdirSync('/dir', {});
        before(store);
        const answers: string[] = [];
        const lock = (view: FsSync) => {
          setSyncMirror(view);
          answers.push(code(() => fs.closeSync(fs.openSync('/dir/lock', 'wx'))));
        };
        const two = guest().fs;
        const one: FsSync = guest((exchange) => {
          if (exchange === freed) {
            store.mkdirSync('/dir', { recursive: true });
            store.rmSync('/dir/lock', { force: true });
          }
          if (exchange !== taken) return;
          lock(two);
          setSyncMirror(one);
        }).fs;
        lock(one);
        if (answers.filter((answer) => answer === 'ok').length > 1)
          rows.push(`freed ${freed} taken ${taken}`);
      }
    expect(rows).toEqual([]);
  });
});

describe('under the owner’s guard', () => {
  /** The guard asked, `apply` run when `free` is called; `after`: what it answers then. */
  function guarded(after?: () => void) {
    const asked: string[] = [];
    let free!: () => void;
    const released = new Promise<void>((resolve) => {
      free = resolve;
    });
    const o = owner({
      guard: async (intents, apply) => {
        asked.push(...intents.map((i) => `${i.kind} ${'path' in i ? i.path : ''}`));
        await released;
        const reply = await apply();
        after?.();
        return reply;
      },
    });
    return { ...o, asked, free };
  }

  it('is asked once for a file made and once for one emptied, for nothing else', () => {
    const asked: string[] = [];
    const { store, guest } = owner({
      guard: (intents, apply) => {
        asked.push(...intents.map((i) => `${i.kind} ${'path' in i ? i.path : ''}`));
        return apply();
      },
    });
    const { open } = guest();
    const row = (path: string, write: Partial<FsOpenForWrite>) => {
      asked.length = 0;
      let answer = 'opened';
      const refusal = code(() => {
        if (open(path, write) === null) answer = 'separate calls';
      });
      return `${refusal === 'ok' ? answer : refusal.split(' ')[0]}: ${asked.join()}`;
    };
    expect([
      row('/n', {}),
      row('/f', { truncate: true }),
      row('/f', {}),
      row('/f', { create: false }),
      row('/f', { exclusive: true, truncate: true }),
      row('/d', { truncate: true }),
      row('/none', { create: false, truncate: true }),
      row('/none/x', { exclusive: true }),
      row('/f/x', {}),
    ]).toEqual([
      'opened: write /n',
      'opened: write /f',
      'opened: ',
      'opened: ',
      'EEXIST: ',
      'EISDIR: ',
      'ENOENT: ',
      'ENOENT: ',
      'ENOTDIR: ',
    ]);
    expect([store.statSync('/n').mode, read(store, '/f')]).toEqual([0o640, '']);
  });

  it('held while the guest is killed: nothing made, nothing emptied, no file left open', async () => {
    const { store, held, guest, free } = guarded();
    const { open, end } = guest();
    const [made, emptied] = [open('/n', {}), open('/f', { truncate: true })];
    end();
    free();
    await expect(made).rejects.toThrow();
    await expect(emptied).rejects.toThrow();
    expect([read(store, '/n'), read(store, '/f'), held]).toEqual([null, 'OLD', []]);
  });

  it('killed once the file is made and before the answer: the file stays, closed', async () => {
    const { store, held, guest, free } = guarded(() => g.end());
    const g = guest();
    const made = g.open('/n', {});
    free();
    await made;
    expect([read(store, '/n'), held]).toEqual(['', []]);
  });

  it('held while another makes the file: that one is opened, emptied only by `O_TRUNC`; `x` is `EEXIST`', async () => {
    for (const [truncate, left] of [
      [false, 'THEIRS'],
      [true, ''],
    ] as const) {
      const { store, asked, held, guest, free } = guarded();
      const { open } = guest();
      const [plain, exclusive] = [open('/n', { truncate }), open('/n', { exclusive: true })];
      store.writeFileSync('/n', bytes('THEIRS'));
      free();
      expect(await plain).toMatchObject({ ino: store.statSync('/n').metadata?.ino });
      await expect(exclusive).rejects.toMatchObject({ code: 'EEXIST', path: '/n' });
      expect([asked, read(store, '/n'), held]).toEqual([['write /n', 'write /n'], left, ['/n']]);
    }
  });

  it('held while a directory comes there: `EISDIR`; a link: the separate calls, nothing changed', async () => {
    const { store, held, guest, free } = guarded();
    const { open } = guest();
    const [directory, link] = [open('/n', { truncate: true }), open('/l', { truncate: true })];
    store.mkdirSync('/n', {});
    store.symlinkSync('/f', '/l');
    free();
    await expect(directory).rejects.toMatchObject({ code: 'EISDIR', path: '/n' });
    expect([await link, read(store, '/f'), held]).toEqual([null, 'OLD', []]);
  });

  it('refused after the change (a publication that failed): its error, no file left open', async () => {
    const { held, guest, free } = guarded(() => {
      throw new Error('not published');
    });
    const { open } = guest();
    const [made, emptied] = [open('/n', {}), open('/f', { truncate: true })];
    free();
    await expect(made).rejects.toThrow('not published');
    await expect(emptied).rejects.toThrow('not published');
    expect(held).toEqual([]);
  });
});

it('the handles a guest closed go with its next open for writing, whatever that answers', () => {
  const { store, held, guest } = owner();
  store.symlinkSync('/f', '/l');
  const { fs: view } = guest();
  const write = { create: true, exclusive: false, truncate: false, mode: 0o644 };
  const answers = ['/n', '/l', '/d'].map((path) => {
    view.openFileSync('/f').closeSync();
    const before = held.join();
    const answer = code(() => view.openForWriteSync(path, write)?.closeSync());
    return `${before} -> ${held.join()} ${answer}`;
  });
  expect(answers).toEqual(['/f -> /n ok', '/f ->  ok', '/f ->  EISDIR undefined']);
});

describe('a store that refuses one step', () => {
  const refusing = (call: string, error: string) =>
    owner({
      store: (name) => {
        if (name === call) throw new VfsError(error as 'EIO', '/n');
      },
    });

  it.each([
    // The create: nothing is there.
    ['writeFileSync', 'EDQUOT', '/n', 'w', null],
    ['writeFileSync', 'EROFS', '/n', 'wx', null],
    // The open of a file just made: as by separate calls, the empty file is there.
    ['openFileSync', 'EIO', '/n', 'w', ''],
    ['openFileSync', 'EIO', '/f', 'w', 'OLD'],
    // The truncate: the file as it was.
    ['change', 'EPERM', '/f', 'w', 'OLD'],
    // The look.
    ['statSync', 'EIO', '/f', 'w', 'OLD'],
  ])(
    '%s: %s of %s with %s is the program’s, no file left open',
    (call, error, path, flags, left) => {
      const { store, held, guest } = refusing(call, error);
      const { fs: view, open } = guest();
      setSyncMirror(view);
      expect(code(() => fs.openSync(path, flags))).toBe(`${error} open`);
      // The owner's answer to the one request, not found by a second look.
      const write = { exclusive: flags === 'wx', truncate: true };
      expect(code(() => open(path, write))).toBe(`${error} undefined`);
      // A handle the guest let go of goes with its next open.
      code(() => open('/d', {}));
      expect([read(store, path), held]).toEqual([left, []]);
    },
  );
});

it('storage refuses the bytes of a file just made: reported and persisted as by the separate calls', async () => {
  vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  const native = () => Promise.reject(new Error('no native handle in this test'));
  const directory = {
    kind: 'directory',
    name: '',
    getFileHandle: native,
    getDirectoryHandle: native,
  };
  async function run(oneExchange: boolean) {
    const disk: string[] = [];
    const store = new OpfsFsSync(directory as unknown as FileSystemDirectoryHandle, {
      readFile: native,
      writeFile: (path, data) => {
        disk.push(`${path} ${data.byteLength}`);
        return path === '/n' ? Promise.reject(new Error('quota')) : Promise.resolve();
      },
      rm: () => Promise.resolve(),
    });
    const handlers = new Map<string, Handler>();
    installRuntimeJsFsHandlers(
      { register: (method: string, handler: Handler) => handlers.set(method, handler) } as never,
      () => store,
    );
    const view: SyncRpcFsSync = createTestSyncRpcFs((method, payload) =>
      (handlers.get(method) as Handler)(payload),
    );
    if (!oneExchange) Object.defineProperty(view, 'openForWriteSync', { value: undefined });
    setSyncMirror(view);
    const answers = ['/n', '/m'].map((path) =>
      code(() => {
        const fd = fs.openSync(path, 'wx');
        fs.writeSync(fd, 'Z');
        fs.closeSync(fd);
      }),
    );
    const report = await store.flush();
    const failed = report.failures.map((f) => JSON.stringify(f, ['path', 'code', 'message']));
    return { answers, disk, total: report.total, failed, left: read(store, '/n') };
  }
  const separate = await run(false);
  expect([separate.answers, separate.total > 0, separate.left]).toEqual([['ok', 'ok'], true, 'Z']);
  expect(await run(true)).toEqual(separate);
});

it('through a relay (a Worker of a Worker): one exchange at each hop, the owner decides', () => {
  const { store, guest } = owner();
  const ownerCalls: string[] = [];
  const top = guest(() => ownerCalls.push('exchange'));
  const relayed = new Map<string, Handler>();
  installRuntimeJsFsHandlers(
    { register: (method: string, handler: Handler) => relayed.set(method, handler) } as never,
    () => top.fs,
  );
  let hops = 0;
  setSyncMirror(
    createTestSyncRpcFs((method, payload) => {
      hops++;
      return (relayed.get(method) as Handler)(payload);
    }),
  );
  const fd = fs.openSync('/n', 'wx', 0o600);
  expect([hops, ownerCalls.length, store.statSync('/n').mode]).toEqual([1, 1, 0o600]);
  fs.writeSync(fd, 'x');
  expect(read(store, '/n')).toBe('x');
  expect(code(() => fs.openSync('/n', 'wx'))).toBe('EEXIST open');
  expect(code(() => fs.openSync('/d', 'w'))).toBe('EISDIR open');
});
