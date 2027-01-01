/**
 * Child side of the sync-fs route (ADR-0539, #914): who answered the request.
 * `XMLHttpRequest` is an absent browser API in Node; the answers are the ones
 * the rifty SW (marked) or a host's server (unmarked) gives.
 */
import { decodeReply, encodeReply, encodeRequest } from '@riftydev/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  answerNoCoiChild,
  createNoCoiChildSyncApi,
  heldTicket,
  noCoiRouteCaller,
  openNoCoiChildRoute,
  setNoCoiChildTransport,
} from './no-coi-child-transport.ts';
import { noCoiOwnerUnanswered } from './owner-unanswered.ts';

function answering(status: number, headers: Record<string, string>, body: Uint8Array) {
  return class {
    status = 0;
    response: ArrayBuffer | null = null;
    responseType = '';
    timeout = 0;
    open() {}
    send() {
      this.status = status;
      this.response = body.slice().buffer;
    }
    getResponseHeader(name: string): string | null {
      const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
      return key === undefined ? null : headers[key]!;
    }
  };
}

// The endpoint the SW handed out in the handshake; `answers=marked`: it marks its answers.
const MARKING = 'https://h/rifty/__rifty_sync_fs/c/t?answers=marked&caller=x';
// From a SW that predates the marks (published `@riftydev/service-worker@0.12.0`).
const LEGACY = 'https://h/rifty/__rifty_sync_fs/c/t?caller=x';

function call(
  status: number,
  headers: Record<string, string>,
  body: Uint8Array,
  endpoint = MARKING,
): unknown {
  vi.stubGlobal('XMLHttpRequest', answering(status, headers, body));
  return createNoCoiChildSyncApi(endpoint).call('stat', {});
}

const sw = { 'Rifty-Sync-Fs': 'v1' };
const octets = { 'Content-Type': 'application/octet-stream' };
const text = new TextEncoder().encode('host');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a child request the rifty SW did not answer', () => {
  it.each([
    ['dev server 404', 404, { 'Content-Type': 'text/plain' }, text],
    ['host 400', 400, { 'Content-Type': 'text/plain' }, text],
    ['proxy 502', 502, { 'Content-Type': 'text/plain' }, text],
    ['proxy 503', 503, { 'Content-Type': 'text/plain' }, text],
    ['proxy 504', 504, { 'Content-Type': 'text/plain' }, text],
    ['host 200 binary', 200, octets, new Uint8Array([0x42])],
    ['host 200 reply-shaped', 200, octets, encodeReply({ ok: true, value: 'host' })],
    ['page fallback', 200, { 'Content-Type': 'text/html' }, text],
  ])('%s → child_process.spawn.service-worker', (_name, status, headers, body) => {
    expect(() => call(status, headers, body)).toThrow(
      expect.objectContaining({
        name: 'NotImplementedError',
        feature: 'child_process.spawn.service-worker',
      }),
    );
  });
});

describe('a child request the rifty SW answered', () => {
  it('returns the owner reply', () => {
    expect(call(200, { ...sw, ...octets }, encodeReply({ ok: true, value: 'owner' }))).toBe(
      'owner',
    );
  });

  it.each([400, 502, 503, 504])('SW %i → outcome unknown, not a refusal', (status) => {
    expect(() => call(status, sw, text)).toThrow(
      `child filesystem transport failed (${status}); mutation outcome unknown`,
    );
  });

  it('SW 504 (its own timer: owner or page blocked) is told apart, off the error the guest gets', () => {
    const thrown = (status: number, endpoint?: string): unknown => {
      try {
        call(status, endpoint === undefined ? sw : {}, text, endpoint);
      } catch (error) {
        return error;
      }
    };
    const blocked = thrown(504);
    expect([blocked, thrown(503), thrown(504, LEGACY)].map(noCoiOwnerUnanswered)).toEqual([
      true,
      false,
      false,
    ]);
    expect(Reflect.ownKeys(blocked as object).sort()).toEqual(['message', 'stack']);
  });
});

describe('an endpoint from a SW that predates the marks (still active after an upgrade)', () => {
  it('returns its unmarked owner reply', () => {
    expect(call(200, octets, encodeReply({ ok: true, value: 'owner' }), LEGACY)).toBe('owner');
  });

  it.each([404, 502, 503, 504])('%i → outcome unknown, as before the marks', (status) => {
    expect(() => call(status, {}, text, LEGACY)).toThrow(
      `child filesystem transport failed (${status}); mutation outcome unknown`,
    );
  });
});

describe('an answer the disk had no room for (ADR-0737)', () => {
  it('is taken through the Service Worker by its number, and its question is not asked again', async () => {
    setNoCoiChildTransport({ endpoint: MARKING, workerUrl: 'w' });
    const child = openNoCoiChildRoute(false);
    const caller = new URL(child.transport.endpoint).searchParams.get('caller') as string;
    const { hold } = noCoiRouteCaller(child.transport.endpoint) as {
      hold(number: number, answer: Uint8Array): void;
    };
    const asked: Uint8Array[] = [];
    vi.stubGlobal(
      'XMLHttpRequest',
      class extends answering(200, { ...sw, ...octets }, encodeReply({ ok: true, value: 'big' })) {
        override send(body?: Uint8Array) {
          asked.push(body as Uint8Array);
          super.send();
        }
      },
    );
    expect(createNoCoiChildSyncApi(MARKING, () => 258).call('stat', {})).toBe('big');
    expect(asked).toEqual([Uint8Array.of(2, 1, 0, 0)]);
    // The page was blocked: the child gave up on 257, whose request comes when 258 is held.
    hold(258, encodeReply({ ok: true, value: 'big' }));
    expect(heldTicket(0xfffffffe)).toEqual(Uint8Array.of(254, 255, 255, 255));
    const take = async (number: number) =>
      decodeReply(await answerNoCoiChild(heldTicket(number), caller));
    const gone = { message: 'this answer is no longer held; mutation outcome unknown' };
    expect(await take(257)).toMatchObject({ ok: false, error: gone });
    vi.stubGlobal('DataView', undefined);
    expect(await take(258)).toEqual({ ok: true, value: 'big' });
    expect(await take(258)).toMatchObject({ ok: false, error: gone });
    child.close();
  });
});

describe('a process a child started', () => {
  it('is a caller of its own: its end, or its parent’s, tells the owner', async () => {
    const realm = async () => {
      vi.resetModules();
      return await import('./no-coi-child-transport.ts');
    };
    const [child, owner] = [await realm(), await realm()];
    // The owner's: its realm is the last one made.
    const { getKernelHandlers } = await import('@riftydev/kernel/internal/rpc');
    const target = new EventTarget();
    const { port1, port2 } = new MessageChannel();
    owner.installNoCoiChildFsOwner(target, () => {});
    target.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { type: 'no-coi-child-fs-connect', endpoint: 'https://h/s/t', workerUrl: 'w' },
        ports: [port1],
      }),
    );
    const first = owner.openNoCoiChildRoute(false);
    const signals: AbortSignal[] = [];
    const routes: unknown[] = [];
    getKernelHandlers().register('seen', (call, route) => {
      signals.push(owner.noCoiCallerEnded(call as string));
      routes.push(route);
    });
    const callerOf = (endpoint: string) => new URL(endpoint).searchParams.get('caller')!;
    const ask = (endpoint: string, method: string, payload: unknown) =>
      port1.onmessage!.call(port1, {
        data: {
          caller: callerOf(endpoint),
          bytes: encodeRequest({ method, payload }),
        },
        ports: [new MessageChannel().port1],
      } as unknown as MessageEvent);
    child.setNoCoiChildTransport(first.transport, (method, payload) => {
      void ask(first.transport.endpoint, method, payload);
      return null;
    });
    const [killed, left] = [child.openNoCoiChildRoute(true), child.openNoCoiChildRoute(true)];
    for (const { endpoint } of [first.transport, killed.transport, left.transport])
      await ask(endpoint, 'seen', callerOf(endpoint));
    // The kernel's signals go down by this very object: one for the child and those under it.
    expect(routes.map((route) => route === first.context)).toEqual([true, true, true]);
    const aborted = () => signals.map((signal) => signal.aborted);
    expect(aborted()).toEqual([false, false, false]);
    killed.close();
    await vi.waitFor(() => expect(aborted()).toEqual([false, true, false]));
    first.close();
    expect(aborted()).toEqual([true, true, true]);
    port1.close();
    port2.close();
  });

  it('whose end its owner does not answer closes without a throw into its parent', async () => {
    vi.resetModules();
    const child = await import('./no-coi-child-transport.ts');
    child.setNoCoiChildTransport({ endpoint: 'https://h/s/t?caller=p', workerUrl: 'w' }, (_, p) => {
      if ((p as { ended?: true }).ended) throw new Error('child filesystem transport failed (503)');
      return null;
    });
    const route = child.openNoCoiChildRoute(true);
    expect(() => route.close()).not.toThrow();
  });
});

describe('the sandbox id', () => {
  const realm = async () => {
    vi.resetModules();
    return await import('./no-coi-child-transport.ts');
  };
  const bridge = (scope: string, caller: string) => ({
    endpoint: `https://h/rifty/__rifty_sync_fs/${scope}/t?caller=${caller}`,
    workerUrl: 'w',
  });

  it('is one in the owner and its children, another in the next sandbox', async () => {
    const [owner, child, other] = [await realm(), await realm(), await realm()];
    owner.setNoCoiChildTransport(bridge('a', '1'));
    child.setNoCoiChildTransport(bridge('a', '2'));
    other.setNoCoiChildTransport(bridge('b', '1'));
    expect(child.noCoiSandboxId()).toBe(owner.noCoiSandboxId());
    expect(other.noCoiSandboxId()).not.toBe(owner.noCoiSandboxId());
  });

  // `skipServiceWorker`: no bridge, so no children either.
  it('without a bridge is one in the realm, another in the next', async () => {
    const [one, two] = [await realm(), await realm()];
    expect(one.noCoiSandboxId()).toBe(one.noCoiSandboxId());
    expect(one.noCoiSandboxId()).not.toBe(two.noCoiSandboxId());
  });
});

describe("a child's fs request once the owner's guest died before its final flush (ADR-0697)", () => {
  it.each(['the Service Worker', 'the reply file'])(
    'by %s: is not run, and none in flight is answered, no error reaches the live child',
    async (way) => {
      vi.resetModules();
      const owner = await import('./no-coi-child-transport.ts');
      const { getKernelHandlers } = await import('@riftydev/kernel/internal/rpc');
      const target = new EventTarget();
      const { port1, port2 } = new MessageChannel();
      owner.installNoCoiChildFsOwner(target, () => {});
      target.dispatchEvent(
        Object.assign(new Event('message'), {
          data: { type: 'no-coi-child-fs-connect', endpoint: 'https://h/s/t', workerUrl: 'w' },
          ports: [port1],
        }),
      );
      const caller = new URL(owner.openNoCoiChildRoute(false).transport.endpoint).searchParams.get(
        'caller',
      );
      const ran: string[] = [];
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      getKernelHandlers().register('held', async () => {
        ran.push('held');
        await held;
        throw new Error('EPERM: the store is sealed');
      });
      getKernelHandlers().register('later', () => void ran.push('later'));
      const replies: unknown[] = [];
      // Past the stop an answer never comes: turns are passed, it is not awaited.
      const turns = async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
      };
      // What the owner gives back: to the reply port at the browser boundary, or to the file's writer.
      const ask = (method: string) => {
        const bytes = encodeRequest({ method, payload: null });
        if (way === 'the reply file')
          void owner.answerNoCoiChild(bytes, caller as string).then((frame) => replies.push(frame));
        else
          port1.onmessage!.call(port1, {
            data: { caller, bytes },
            ports: [{ postMessage: (frame: unknown) => replies.push(frame), close() {} }],
          } as unknown as MessageEvent);
        return turns();
      };
      await ask('later');
      expect(replies).toHaveLength(1);
      await ask('held');
      owner.stopNoCoiChildRequests();
      release();
      await turns();
      await ask('later');
      expect({ ran, replies: replies.length }).toEqual({ ran: ['later', 'held'], replies: 1 });
      port1.close();
      port2.close();
    },
  );
});

// A child's open for writing is one request (ADR-0645): the page's stop finds it done or not begun, no guard
// holds it between (this owner has none). What is there is what a kill leaves in Node: the whole open's file.
it.each([
  ['a free name', { create: true, exclusive: false, truncate: true }, '/new', ''],
  ['a free name, `wx`', { create: true, exclusive: true, truncate: true }, '/new', ''],
  ['a file, `w`', { create: true, exclusive: false, truncate: true }, '/old', ''],
  ['a file, `a`', { create: true, exclusive: false, truncate: false }, '/old', 'OLD'],
])(
  "a child's open for writing of %s and the stop: asked before it, done and unanswered; after it, not run",
  async (_, flags, path, left) => {
    for (const asked of ['before', 'after']) {
      vi.resetModules();
      const owner = await import('./no-coi-child-transport.ts');
      const { MemoryFsSync, setSyncMirror } = await import('@riftydev/vfs/internal');
      const store = new MemoryFsSync();
      store.writeFileSync('/old', new TextEncoder().encode('OLD'));
      let opened = 0;
      const open = store.openFileSync.bind(store);
      store.openFileSync = (at) => {
        const file = open(at);
        opened++;
        return file;
      };
      setSyncMirror(store);
      const target = new EventTarget();
      const { port1, port2 } = new MessageChannel();
      owner.installNoCoiChildFsOwner(target, () => {});
      target.dispatchEvent(
        Object.assign(new Event('message'), {
          data: { type: 'no-coi-child-fs-connect', endpoint: 'https://h/s/t', workerUrl: 'w' },
          ports: [port1],
        }),
      );
      const { endpoint } = owner.openNoCoiChildRoute(false).transport;
      const caller = new URL(endpoint).searchParams.get('caller') as string;
      const found = () =>
        store.existsSync(path) ? new TextDecoder().decode(store.readFileBytesSync(path)) : null;
      const state = () => ({ file: found(), opened, replies });
      const write = { ...flags, mode: 0o640 };
      const bytes = encodeRequest({
        method: 'fs.openForWrite',
        payload: { path, closed: [], write },
      });
      let replies = 0;
      const untouched = state();
      const ask = () => void owner.answerNoCoiChild(bytes, caller).then(() => replies++);
      if (asked === 'before') ask();
      // The stop's own turn, not a later one: all of the open is behind it, or none.
      const atStop = state();
      owner.stopNoCoiChildRequests();
      if (asked === 'after') ask();
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
      const expected = asked === 'before' ? { file: left, opened: 1, replies: 0 } : untouched;
      expect([asked, atStop, state()]).toEqual([asked, expected, expected]);
      port1.close();
      port2.close();
    }
  },
);
