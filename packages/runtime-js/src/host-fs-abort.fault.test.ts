/**
 * A host's `signal` stops its own wait on `fs`/`projectFs`, never the op the Worker took (ADR-0418).
 * Only the unavailable browser Worker boundary is replaced; the host is real.
 */
import { promises as nodeFs } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RuntimeFs, untilAborted } from './host-fs.ts';
import { spawnToolchainRuntime } from './host.ts';
import {
  SANDBOX_TOOLCHAIN_PROTOCOL,
  type ToolchainActivationState,
  type ToolchainHostMessage,
  type ToolchainWorkerMessage,
} from './protocol.ts';

/** Where the Worker says a write landed. */
const LANDED = { changed: { at: ['/dev/package.json'], times: {} } };

class Peer {
  static latest: Peer;
  readonly sent: ToolchainHostMessage[] = [];
  private receive?: (event: MessageEvent<ToolchainWorkerMessage>) => void;
  constructor() {
    Peer.latest = this;
  }
  addEventListener(type: string, listener: (event: MessageEvent<ToolchainWorkerMessage>) => void) {
    if (type === 'message') this.receive = listener;
  }
  // The browser's clone: an AbortSignal on the wire throws DataCloneError, as it would.
  postMessage(message: ToolchainHostMessage) {
    this.sent.push(structuredClone(message));
  }
  terminate() {}
  emit(data: ToolchainWorkerMessage) {
    this.receive?.({ data } as MessageEvent<ToolchainWorkerMessage>);
  }
  /** The last data request's correlation id. */
  lastId(): number {
    const message = this.sent.at(-1);
    if (message?.type === 'fs') return message.request.id;
    if (message?.type === 'toolchain') return message.request.id;
    throw new Error('Expected a request');
  }
  requests(): number {
    return this.sent.filter((m) => m.type === 'fs' || m.type === 'toolchain').length;
  }
}

const state: ToolchainActivationState = {
  cwd: '/dev',
  bindings: [],
  vfsBackend: 'memory',
  files: [{ path: '/dev/package.json', data: new Uint8Array([1]) }],
};

async function boot() {
  vi.stubGlobal('Worker', Peer);
  const runtime = spawnToolchainRuntime({ workerUrl: '/toolchain.js' });
  const peer = Peer.latest;
  peer.emit({ type: 'ready' });
  peer.emit({
    type: 'toolchain-ready',
    protocol: SANDBOX_TOOLCHAIN_PROTOCOL,
    vfsBackend: 'memory',
    capabilities: [],
  });
  await runtime.toolchainReady;
  const restoring = runtime.restoreToolchainState(state);
  await Promise.resolve();
  peer.emit({ type: 'toolchain-result', result: { id: peer.lastId(), ok: true } });
  await restoring;
  return { runtime, peer };
}

/** Node v24.16.0 `fs.promises.readFile(p, { signal })` after `abort(reason)`. */
function nodeAbort(reason: unknown) {
  return {
    name: 'AbortError',
    code: 'ABORT_ERR',
    message: 'The operation was aborted',
    cause: reason,
  };
}

async function rejection(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: Error & { code?: string }) => error,
  );
}

const flushed = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('fs abort: the caller stops waiting', () => {
  it('an aborted signal rejects AbortError and sends nothing', async () => {
    const { runtime, peer } = await boot();
    const before = peer.requests();
    const reason = new Error('turn stopped');
    const controller = new AbortController();
    controller.abort(reason);
    const { signal } = controller;
    const calls = [
      runtime.fs.readFile('/a', { signal }),
      runtime.fs.readFile('/a', { encoding: 'utf8', signal }),
      runtime.fs.writeFile('/a', 'x', { signal }),
      runtime.fs.readdir('/', { signal }),
      runtime.fs.stat('/a', { signal }),
      runtime.fs.mkdir('/d', { recursive: true, signal }),
      runtime.fs.rename('/a', '/b', { signal }),
      runtime.fs.rm('/a', { recursive: true, signal }),
      runtime.fs.flush({ signal }),
      runtime.projectFs({ root: '/dev' }).rm('x', { signal }),
    ];
    for (const call of calls) {
      const error = await rejection(call);
      expect(error).toBeInstanceOf(Error);
      expect({ ...error, name: error.name, message: error.message, cause: error.cause }).toEqual(
        nodeAbort(reason),
      );
      expect(Object.keys(error)).toEqual(['code', 'name']);
    }
    expect(peer.requests()).toBe(before);
    runtime.dispose();
  });

  it('a value that is not a signal is refused before anything is sent', async () => {
    const { runtime, peer } = await boot();
    const before = peer.requests();
    const error = await rejection(runtime.fs.readdir('/', { signal: 5 as unknown as AbortSignal }));
    expect(error).toBeInstanceOf(TypeError);
    expect(error.code).toBe('ERR_INVALID_ARG_TYPE');
    expect(error.message).toBe(
      'The "options.signal" property must be an instance of AbortSignal. Received type number (5)',
    );
    expect(peer.requests()).toBe(before);
    runtime.dispose();
  });

  it("a value that is not a signal: the same TypeError as this process's Node fs", async () => {
    const { runtime, peer } = await boot();
    const before = peer.requests();
    const named = function named() {};
    const values: unknown[] = [
      null,
      'plain',
      "it's",
      'x'.repeat(40),
      'a'.repeat(28),
      'a'.repeat(29),
      `${'a'.repeat(30)}'`,
      `a'"b\\`,
      -0,
      Number.NaN,
      10n,
      true,
      Symbol('s'),
      named,
      () => {},
      {},
      [],
      new Map(),
      { constructor: { name: 'Named' } },
      { constructor: { name: '' } },
    ];
    for (const value of values) {
      const node = await rejection(nodeFs.readFile('/', { signal: value as AbortSignal }));
      const ours = await rejection(runtime.fs.readdir('/', { signal: value as AbortSignal }));
      expect(ours).toBeInstanceOf(TypeError);
      expect({ code: ours.code, message: ours.message }).toEqual({
        code: node.code,
        message: node.message,
      });
    }
    // No `constructor`: Node prints `inspect(value, { depth: -1 })`; the page does not carry
    // inspect and prints `[Object]`, `[Array]` for an array (ADR-0418).
    for (const [bare, shown] of [
      [Object.create(null), '[Object]'],
      [Object.setPrototypeOf([], null), '[Array]'],
    ] as const) {
      const error = await rejection(runtime.fs.readdir('/', { signal: bare as AbortSignal }));
      expect({ code: error.code, message: error.message }).toEqual({
        code: 'ERR_INVALID_ARG_TYPE',
        message: `The "options.signal" property must be an instance of AbortSignal. Received ${shown}`,
      });
    }
    expect(peer.requests()).toBe(before);
    runtime.dispose();
  });

  it('a signal-shaped value is read as Node reads it: polled `aborted`, no subscription', async () => {
    const { runtime, peer } = await boot();
    // Node v24.16.0 `fs.promises.readFile(p, { signal: { aborted: false } })` reads the file.
    const shaped = { aborted: false, reason: undefined as unknown };
    const reading = runtime.fs.readdir('/', { signal: shaped as unknown as AbortSignal });
    peer.emit({ type: 'fs-result', result: { id: peer.lastId(), ok: true, value: [] } });
    await expect(reading).resolves.toEqual([]);
    // Aborted by the time the reply lands: Node's next check rejects AbortError.
    const removing = runtime.fs.rm('/a', { signal: shaped as unknown as AbortSignal });
    shaped.aborted = true;
    shaped.reason = 'x';
    peer.emit({
      type: 'fs-result',
      result: { id: peer.lastId(), ok: true, value: { applied: 'yes', persistence: 'flushed' } },
    });
    expect(await rejection(removing)).toMatchObject({ name: 'AbortError', cause: 'x' });
    // Its own event methods are never called (Node's fs never calls them), however they behave.
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const boom = () => {
        throw new Error('boom');
      };
      for (const events of [
        { addEventListener() {} },
        { addEventListener() {}, removeEventListener: boom },
        { addEventListener: boom, removeEventListener: boom },
      ]) {
        const duck = { aborted: false, ...events } as unknown as AbortSignal;
        const listing = runtime.fs.readdir('/', { signal: duck });
        peer.emit({ type: 'fs-result', result: { id: peer.lastId(), ok: true, value: [] } });
        await expect(listing).resolves.toEqual([]);
      }
      await flushed();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    runtime.dispose();
  });

  it('a real AbortSignal from another realm (not instanceof here) rejects at once', async () => {
    const { runtime } = await boot();
    const controller = new AbortController();
    // Another realm's signal: a real one whose prototype chain is not this realm's.
    const foreign = Object.create(null) as object;
    for (const proto of [EventTarget.prototype, AbortSignal.prototype])
      Object.defineProperties(foreign, Object.getOwnPropertyDescriptors(proto));
    Object.setPrototypeOf(controller.signal, foreign);
    expect(controller.signal instanceof AbortSignal).toBe(false);
    const listing = runtime.fs.readdir('/', { signal: controller.signal });
    controller.abort('stopped');
    // No reply: the Worker still holds the op.
    expect(await rejection(listing)).toMatchObject({ name: 'AbortError', cause: 'stopped' });
    runtime.dispose();
  });

  it("a signal-shaped value whose read throws rejects the call with that error, as Node's", async () => {
    const { runtime, peer } = await boot();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      // Node v24.16.0 `fs.promises.readFile`: rejects with the getter's error.
      let reads = 0;
      const late = {
        get aborted() {
          reads += 1;
          if (reads > 1) throw new Error('aborted getter failed');
          return false;
        },
      } as unknown as AbortSignal;
      const listing = runtime.fs.readdir('/', { signal: late });
      peer.emit({ type: 'fs-result', result: { id: peer.lastId(), ok: true, value: [] } });
      expect(await rejection(listing)).toMatchObject({ message: 'aborted getter failed' });
      // Throwing on the first read: a rejected promise, never a synchronous throw.
      const early = {
        get aborted(): boolean {
          throw new Error('first read failed');
        },
      };
      let returned: Promise<unknown> | undefined;
      expect(() => {
        returned = untilAborted(early, async () => 1);
      }).not.toThrow();
      expect(await rejection(returned as Promise<unknown>)).toMatchObject({
        message: 'first read failed',
      });
      await flushed();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    runtime.dispose();
  });

  it('a signal never reaches the wire; its options do', async () => {
    const { runtime, peer } = await boot();
    const { signal } = new AbortController();
    const removing = runtime.fs.rm('/a', { recursive: true, signal });
    expect(peer.sent.at(-1)).toEqual({
      type: 'fs',
      request: { id: peer.lastId(), op: 'rm', path: '/a', options: { recursive: true } },
    });
    peer.emit({
      type: 'fs-result',
      result: { id: peer.lastId(), ok: true, value: { applied: 'yes', persistence: 'flushed' } },
    });
    await expect(removing).resolves.toEqual({ applied: 'yes', persistence: 'flushed' });
    const reading = runtime.fs.readFile('/a', { encoding: 'utf8', signal });
    expect(peer.sent.at(-1)).toEqual({
      type: 'fs',
      request: { id: peer.lastId(), op: 'readFile', path: '/a', encoding: { encoding: 'utf8' } },
    });
    peer.emit({ type: 'fs-result', result: { id: peer.lastId(), ok: true, value: 'text' } });
    await expect(reading).resolves.toBe('text');
    const bytes = runtime.fs.readFile('/a', { signal });
    expect(peer.sent.at(-1)).toEqual({
      type: 'fs',
      request: { id: peer.lastId(), op: 'readFile', path: '/a' },
    });
    peer.emit({
      type: 'fs-result',
      result: { id: peer.lastId(), ok: true, value: new Uint8Array([7]) },
    });
    await expect(bytes).resolves.toEqual(new Uint8Array([7]));
    // No encoding, as Node: `null` and `{ encoding: null }` read bytes.
    for (const none of [null, { encoding: null, signal } as const]) {
      const read: Promise<Uint8Array> = runtime.fs.readFile('/a', none);
      expect(peer.sent.at(-1)).toEqual({
        type: 'fs',
        request: { id: peer.lastId(), op: 'readFile', path: '/a' },
      });
      peer.emit({
        type: 'fs-result',
        result: { id: peer.lastId(), ok: true, value: new Uint8Array([8]) },
      });
      await expect(read).resolves.toEqual(new Uint8Array([8]));
    }
    // Options held in a variable still type the read as text, as it resolves.
    const utf8: { encoding: 'utf8'; signal: AbortSignal } = { encoding: 'utf8', signal };
    const held: Promise<string> = runtime.fs.readFile('/a', utf8);
    peer.emit({ type: 'fs-result', result: { id: peer.lastId(), ok: true, value: 'held' } });
    await expect(held).resolves.toBe('held');
    runtime.dispose();
  });

  it('options that may hold an encoding fit neither read type', () => {
    const typeOnly = (fs: RuntimeFs, maybe: { encoding?: 'utf8'; signal?: AbortSignal }) =>
      // @ts-expect-error the result may be text or bytes
      fs.readFile('/a', maybe);
    expect(typeOnly).toBeTypeOf('function');
  });

  it("an earlier listener's stopImmediatePropagation delays the abort to the reply, never resolves", async () => {
    const { runtime, peer } = await boot();
    const controller = new AbortController();
    controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
    const reading = runtime.fs.readdir('/', { signal: controller.signal });
    controller.abort('stopped');
    peer.emit({ type: 'fs-result', result: { id: peer.lastId(), ok: true, value: [] } });
    expect(await rejection(reading)).toMatchObject({ name: 'AbortError', cause: 'stopped' });
    // The transport's own rejection (here: dispose), too, reaches the caller as the abort.
    const hidden = new AbortController();
    hidden.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
    const stating = runtime.fs.stat('/a', { signal: hidden.signal });
    hidden.abort('stopped');
    runtime.dispose();
    expect(await rejection(stating)).toMatchObject({ name: 'AbortError', cause: 'stopped' });
  });

  it('a project op aborted while it waits for the toolchain is never sent', async () => {
    vi.stubGlobal('Worker', Peer);
    const runtime = spawnToolchainRuntime({ workerUrl: '/toolchain.js' });
    const peer = Peer.latest;
    const controller = new AbortController();
    const writing = runtime
      .projectFs({ root: '/dev' })
      .writeFile('a', 'x', { signal: controller.signal });
    controller.abort('stopped');
    expect(await rejection(writing)).toMatchObject({ name: 'AbortError', cause: 'stopped' });
    peer.emit({ type: 'ready' });
    peer.emit({
      type: 'toolchain-ready',
      protocol: SANDBOX_TOOLCHAIN_PROTOCOL,
      vfsBackend: 'memory',
      capabilities: [],
    });
    await runtime.toolchainReady;
    await flushed();
    expect(peer.requests()).toBe(0);
    runtime.dispose();
  });

  it('abort while the Worker holds a write: rejects now; the late reply still lands in recovery', async () => {
    const { runtime, peer } = await boot();
    const controller = new AbortController();
    const writing = runtime.fs.writeFile('/dev/package.json', new Uint8Array([2]), {
      signal: controller.signal,
    });
    const id = peer.lastId();
    controller.abort();
    const error = await rejection(writing);
    expect(error.name).toBe('AbortError');
    expect(error.cause).toBe(controller.signal.reason);
    // Not yet applied as far as the host knows.
    expect(runtime.snapshotToolchainState()?.files[0]?.data).toEqual(new Uint8Array([1]));
    peer.emit({ type: 'fs-result', result: { id, ok: true, ...LANDED } });
    await flushed();
    expect(runtime.snapshotToolchainState()?.files[0]?.data).toEqual(new Uint8Array([2]));
    runtime.dispose();
  });

  it('abort while the Worker holds a project op: rejects now; the late reply still lands in recovery', async () => {
    const { runtime, peer } = await boot();
    const controller = new AbortController();
    const writing = runtime
      .projectFs({ root: '/dev' })
      .writeFile('package.json', new Uint8Array([3]), { signal: controller.signal });
    await flushed();
    const id = peer.lastId();
    controller.abort();
    expect((await rejection(writing)).name).toBe('AbortError');
    peer.emit({
      type: 'toolchain-result',
      result: { id, ok: true, value: { fsResult: { id, ok: true, ...LANDED } } },
    });
    await flushed();
    expect(runtime.snapshotToolchainState()?.files[0]?.data).toEqual(new Uint8Array([3]));
    runtime.dispose();
  });

  it('abort racing the reply: the first to settle the caller wins; recovery applies either way', async () => {
    const { runtime, peer } = await boot();
    const late = new AbortController();
    const first = runtime.fs.writeFile('/dev/package.json', new Uint8Array([4]), {
      signal: late.signal,
    });
    peer.emit({ type: 'fs-result', result: { id: peer.lastId(), ok: true, ...LANDED } });
    late.abort();
    expect((await rejection(first)).name).toBe('AbortError');
    await flushed();
    expect(runtime.snapshotToolchainState()?.files[0]?.data).toEqual(new Uint8Array([4]));

    const after = new AbortController();
    const second = runtime.fs.writeFile('/dev/package.json', new Uint8Array([5]), {
      signal: after.signal,
    });
    peer.emit({ type: 'fs-result', result: { id: peer.lastId(), ok: true, ...LANDED } });
    await expect(second).resolves.toBeUndefined();
    after.abort();
    expect(runtime.snapshotToolchainState()?.files[0]?.data).toEqual(new Uint8Array([5]));
    runtime.dispose();
  });

  it('abort, then dispose: the held op settles once, inside, with no unhandled rejection', async () => {
    const { runtime } = await boot();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const controller = new AbortController();
      const writing = runtime.fs.writeFile('/dev/package.json', 'lost', {
        signal: controller.signal,
      });
      controller.abort();
      expect((await rejection(writing)).name).toBe('AbortError');
      runtime.dispose();
      await flushed();
      expect(unhandled).not.toHaveBeenCalled();
      expect(runtime.snapshotToolchainState()).toEqual(state);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('one signal on several calls rejects each; their late replies are dropped', async () => {
    const { runtime, peer } = await boot();
    const controller = new AbortController();
    const { signal } = controller;
    const reading = runtime.fs.readdir('/', { signal });
    const readId = peer.lastId();
    const stating = runtime.fs.stat('/a', { signal });
    const statId = peer.lastId();
    controller.abort();
    expect((await rejection(reading)).name).toBe('AbortError');
    expect((await rejection(stating)).name).toBe('AbortError');
    peer.emit({ type: 'fs-result', result: { id: readId, ok: true, value: [] } });
    peer.emit({
      type: 'fs-result',
      result: { id: statId, ok: false, error: { name: 'Error', message: 'gone', code: 'ENOENT' } },
    });
    await flushed();
    runtime.dispose();
  });

  it('a call that completes removes its abort listener', async () => {
    const { runtime, peer } = await boot();
    const { signal } = new AbortController();
    const add = vi.spyOn(signal, 'addEventListener');
    const remove = vi.spyOn(signal, 'removeEventListener');
    const reading = runtime.fs.readdir('/', { signal });
    peer.emit({ type: 'fs-result', result: { id: peer.lastId(), ok: true, value: [] } });
    await reading;
    const failing = runtime.fs.stat('/a', { signal });
    peer.emit({
      type: 'fs-result',
      result: {
        id: peer.lastId(),
        ok: false,
        error: { name: 'Error', message: 'x', code: 'ENOENT' },
      },
    });
    await rejection(failing);
    await flushed();
    expect(add).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls.map((call) => call[1])).toEqual(add.mock.calls.map((call) => call[1]));
    runtime.dispose();
  });
});
