/**
 * ADR-0529's WebAssembly hold as accounting: one ref per call that starts a host compile job,
 * taken at the call, released when it settles; the drain ends only after the last release. The
 * boundary is V8's compile timing: the target's `compile`/`instantiate` return promises this test
 * settles. The wrapper, the ref count and `awaitDrain` are the real ones.
 */
import { createRequire } from 'node:module';
import { setProcessEndingProbe } from '@riftydev/io';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { activeRefs, awaitDrain, resetKeepalive } from '../internal/event-loop-keepalive.ts';
import { installWebAssemblyHold } from './host-async-hold.ts';
import { installHostAsyncKeepalive } from './host-async-keepalive.ts';

afterEach(() => resetKeepalive());

type Settle = { resolve(value: unknown): void; reject(reason: unknown): void };
/** A WebAssembly namespace whose calls stay pending until the test settles them. */
function wasmTarget() {
  const pending: Settle[] = [];
  const call = (): Promise<unknown> =>
    new Promise((resolve, reject) => pending.push({ resolve, reject }));
  const WebAssembly = {
    compile: function compile(_source: unknown) {
      return call();
    },
    instantiate: function instantiate(_source: unknown, _imports?: unknown) {
      return call();
    },
  };
  installHostAsyncKeepalive({ WebAssembly } as never);
  return {
    wasm: WebAssembly as Record<'compile' | 'instantiate', (...a: unknown[]) => Promise<unknown>>,
    pending,
  };
}
const turn = () => new Promise((r) => setImmediate(r));
const bytes = () => Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0);

describe('WebAssembly hold accounting (ADR-0529)', () => {
  it('one ref per pending call, from the call to its settle', async () => {
    const { wasm, pending } = wasmTarget();
    const a = wasm.compile(bytes());
    expect(activeRefs()).toBe(1);
    const b = wasm.instantiate(bytes().buffer, {});
    expect(activeRefs()).toBe(2);
    pending[1]?.reject(new TypeError('imports'));
    await expect(b).rejects.toThrow('imports');
    expect(activeRefs()).toBe(1);
    pending[0]?.resolve('module');
    await expect(a).resolves.toBe('module');
    expect(activeRefs()).toBe(0);
  });

  it('the drain ends only after the last release, on its idle rounds', async () => {
    const { wasm, pending } = wasmTarget();
    void wasm.compile(bytes());
    const rounds: (() => void)[] = [];
    let drained = false;
    void awaitDrain({ scheduleMacrotask: (cb) => rounds.push(cb) }).then(() => {
      drained = true;
    });
    const round = async (): Promise<void> => {
      rounds.shift()?.();
      await turn();
    };
    for (let i = 0; i < 20; i++) await round();
    expect(drained).toBe(false);
    pending[0]?.resolve('module');
    await turn();
    await round();
    expect(drained).toBe(false); // first idle sample
    await round();
    expect(drained).toBe(true);
  });

  it('V8 settles these inside the call: no ref', () => {
    const { wasm, pending } = wasmTarget();
    const source = new globalThis.WebAssembly.Module(bytes());
    for (const args of [
      [source],
      [source, {}],
      [5],
      [],
      [new DataView(new ArrayBuffer(8))],
      [new SharedArrayBuffer(8)],
      [new Uint8Array(0)],
      [bytes(), 5],
      [bytes(), null],
    ]) {
      void wasm.instantiate(...args).catch(() => {});
      void wasm.compile(...args).catch(() => {});
    }
    // Held: `compile(bytes(), 5)` and `compile(bytes(), null)` — V8 compiles them as a job (Node: async).
    expect(activeRefs()).toBe(2);
    expect(pending).toHaveLength(18);
  });
});

describe('a call begun once the process is ending', () => {
  afterEach(() => setProcessEndingProbe(() => false));

  it('settles on a shared realm: rifty’s own digest and compile run there after a command’s exit()', async () => {
    setProcessEndingProbe(() => true);
    const subtle = {
      prototype: { constructor: null, digest: async (): Promise<string> => 'sha' },
    };
    installHostAsyncKeepalive({ SubtleCrypto: subtle } as never);
    await expect(subtle.prototype.digest()).resolves.toBe('sha');
    const { wasm, pending } = wasmTarget();
    const module = wasm.compile(bytes());
    pending[0]?.resolve('module');
    await expect(module).resolves.toBe('module');
    expect(activeRefs()).toBe(0);
  });

  // The call itself runs, as Node's (its option getters are read); only V8's platform task is late.
  it('is made; a platform task’s completion never comes, and holds nothing, where every call is the guest’s', async () => {
    const { wasm, pending } = wasmTarget();
    let ending = false;
    installWebAssemblyHold({ WebAssembly: wasm } as never, () => ending);
    const before = wasm.compile(bytes());
    pending[0]?.resolve('module 1');
    await expect(before).resolves.toBe('module 1');
    ending = true;
    const seen: unknown[] = [];
    for (const call of [wasm.compile(bytes()), wasm.instantiate(bytes())])
      call.then((value) => seen.push(value));
    expect(pending).toHaveLength(3);
    await turn();
    for (const late of pending.slice(1)) late.resolve('late');
    await turn();
    expect({ seen, refs: activeRefs() }).toEqual({ seen: [], refs: 0 });
  });

  it('is answered where V8 settles it inside the call (a throwing option getter)', async () => {
    const refused = async (_source: unknown): Promise<string> => {
      throw new Error('getter');
    };
    const WebAssembly = { compile: refused, instantiate: refused };
    installWebAssemblyHold({ WebAssembly } as never, () => true);
    await expect(WebAssembly.compile(bytes())).rejects.toThrow('getter');
    await expect(WebAssembly.instantiate(bytes())).rejects.toThrow('getter');
    expect(activeRefs()).toBe(0);
  });
});

/** What the test takes of the npm `ws` server (the tree has no `@types/ws`). */
interface Peer {
  close(code: number, reason: string): void;
  terminate(): void;
}
interface Wss {
  once(event: 'listening', listener: () => void): unknown;
  on(event: 'connection', listener: (peer: Peer, req: { readonly url?: string }) => void): unknown;
  address(): { readonly port: number };
  readonly clients: Set<Peer>;
  close(done: () => void): void;
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { host: string; port: 0 }) => Wss;
};

// Node's own `WebSocket` (undici): its events are not trusted. Wrapped once, as a realm's.
describe("an outside WebSocket holds the loop until it is closed, as Node's socket", () => {
  let wss: Wss;
  let url: string;
  const target = { WebSocket };
  beforeAll(async () => {
    installHostAsyncKeepalive(target as never);
    wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    wss.on('connection', (peer, req) => {
      if (req.url === '/close') peer.close(1000, 'bye');
      else if (req.url === '/terminate') peer.terminate();
    });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    url = `ws://127.0.0.1:${wss.address().port}`;
  });
  afterAll(async () => {
    for (const peer of wss.clients) peer.terminate();
    await new Promise<void>((resolve) => wss.close(resolve));
  });
  const open = (path = '/') => new target.WebSocket(url + path);
  const event = (socket: WebSocket, name: 'open' | 'close') =>
    new Promise((resolve) => socket.addEventListener(name, resolve, { once: true }));

  it.each(['/close', '/terminate'])(
    'the server ends it (%s): no hold after its close',
    async (path) => {
      const socket = open(path);
      expect(activeRefs()).toBe(1);
      await event(socket, 'close');
      expect(activeRefs()).toBe(0);
    },
  );

  it('the client closes it: no hold after its close', async () => {
    const socket = open();
    await event(socket, 'open');
    socket.close();
    expect(activeRefs()).toBe(1);
    await event(socket, 'close');
    expect(activeRefs()).toBe(0);
  });

  it("a program's own close event ends nothing: the open socket holds on", async () => {
    const sockets = [open(), open(), open()];
    await Promise.all(sockets.map((socket) => event(socket, 'open')));
    sockets[0]?.dispatchEvent(new Event('close'));
    expect(activeRefs()).toBe(3);
    sockets[0]?.close();
    await event(sockets[0] as WebSocket, 'close');
    expect(activeRefs()).toBe(2);
    for (const socket of sockets.slice(1)) socket.close();
    await Promise.all(sockets.slice(1).map((socket) => event(socket, 'close')));
    expect(activeRefs()).toBe(0);
  });

  // A program's `readyState` is not the socket's.
  const own = (get: () => unknown): PropertyDescriptor => ({ configurable: true, get });
  it.each<[string, (path: string) => WebSocket]>([
    [
      'of a subclass',
      (path) =>
        new (class extends target.WebSocket {
          override get readyState(): 1 {
            return 1;
          }
        })(url + path),
    ],
    [
      'of the instance',
      (path) =>
        Object.defineProperty(
          open(path),
          'readyState',
          own(() => 1),
        ),
    ],
    [
      'that throws',
      (path) =>
        Object.defineProperty(
          open(path),
          'readyState',
          own(() => {
            throw new Error('readyState');
          }),
        ),
    ],
  ])('no hold after its close, with a `readyState` %s', async (_name, make) => {
    const socket = make('/close');
    expect(activeRefs()).toBe(1);
    await event(socket, 'close');
    expect(activeRefs()).toBe(0);
  });

  it('no hold after its close, with a `readyState` put on the prototype', async () => {
    const { prototype } = WebSocket;
    const before = Object.getOwnPropertyDescriptor(prototype, 'readyState') as PropertyDescriptor;
    Object.defineProperty(
      prototype,
      'readyState',
      own(() => 1),
    );
    try {
      await event(open('/close'), 'close');
      expect(activeRefs()).toBe(0);
    } finally {
      Object.defineProperty(prototype, 'readyState', before);
    }
  });

  it("a program's `readyState` of 3 and its own close event: the open socket holds on", async () => {
    const socket = Object.defineProperty(
      open(),
      'readyState',
      own(() => 3),
    );
    await event(socket, 'open');
    socket.dispatchEvent(new Event('close'));
    expect(activeRefs()).toBe(1);
    socket.close();
    await event(socket, 'close');
    expect(activeRefs()).toBe(0);
  });
});
