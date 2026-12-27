import { afterEach, describe, expect, it, vi } from 'vitest';
import { SW_CLAIM, SW_FRAME_VERSION, SW_PING, SW_PONG, SW_ROUTING_VERSION } from './protocol.ts';

type ScopeListener = (event: ExtendableMessageEvent) => void;

/** The Service Worker's first run. */
const noCaches = { open: async () => ({ match: async () => undefined, put: async () => {} }) };

async function loadMessageListeners(): Promise<ScopeListener[]> {
  const messageListeners: ScopeListener[] = [];
  vi.stubGlobal('self', {
    addEventListener(type: string, listener: EventListener): void {
      if (type === 'message') messageListeners.push(listener as ScopeListener);
    },
    removeEventListener: vi.fn(),
    skipWaiting: vi.fn(async () => {}),
    caches: noCaches,
    clients: {
      claim: vi.fn(async () => {}),
      matchAll: vi.fn(async () => []),
    },
    location: { origin: 'https://workbench.invalid', href: 'https://workbench.invalid/sw.js' },
    registration: { scope: 'https://workbench.invalid/' },
  });
  await import('./sw.ts');
  return messageListeners;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('service-worker control ping', () => {
  it('replies on the transferred port instead of the global source', async () => {
    const messageListeners = await loadMessageListeners();

    const source = { id: 'page', postMessage: vi.fn() };
    const replyPort = { postMessage: vi.fn(), close: vi.fn() };
    const event = {
      data: {
        type: SW_PING,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      },
      source,
      ports: [replyPort],
    } as unknown as ExtendableMessageEvent;
    for (const listener of messageListeners) listener(event);

    expect(replyPort.postMessage).toHaveBeenCalledWith({
      type: SW_PONG,
      frameVersion: SW_FRAME_VERSION,
      routingVersion: SW_ROUTING_VERSION,
      from: 'service-worker',
      previewPrefix: '/preview/',
      transportErrorToken: expect.stringMatching(/^.+$/),
    });
    expect(replyPort.close).toHaveBeenCalledTimes(1);
    expect(source.postMessage).not.toHaveBeenCalled();
  });

  it('keeps the legacy source reply for a zero-port PING', async () => {
    const messageListeners = await loadMessageListeners();
    const source = { id: 'legacy-page', postMessage: vi.fn() };
    const event = {
      data: {
        type: SW_PING,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      },
      source,
      ports: [],
    } as unknown as ExtendableMessageEvent;
    for (const listener of messageListeners) listener(event);

    expect(source.postMessage).toHaveBeenCalledWith({
      type: SW_PONG,
      frameVersion: SW_FRAME_VERSION,
      routingVersion: SW_ROUTING_VERSION,
      from: 'service-worker',
      previewPrefix: '/preview/',
      transportErrorToken: expect.stringMatching(/^.+$/),
    });
  });

  it('omits transportErrorToken in SW_PONG for untrusted preview document clients (ADR-0160)', async () => {
    const fetchListeners: ((event: unknown) => void)[] = [];
    const messageListeners: ScopeListener[] = [];
    vi.stubGlobal('self', {
      addEventListener(type: string, listener: EventListener): void {
        if (type === 'message') messageListeners.push(listener as ScopeListener);
        if (type === 'fetch') fetchListeners.push(listener as (event: unknown) => void);
      },
      removeEventListener: vi.fn(),
      skipWaiting: vi.fn(async () => {}),
      caches: noCaches,
      clients: {
        claim: vi.fn(async () => {}),
        matchAll: vi.fn(async () => []),
        get: vi.fn(async () => undefined),
      },
      location: { origin: 'https://workbench.invalid', href: 'https://workbench.invalid/sw.js' },
      registration: { scope: 'https://workbench.invalid/' },
    });
    await import('./sw.ts');

    // Simulate a preview document navigation so 'iframe-guest' is recorded as an untrusted preview client.
    const req = new Request('https://workbench.invalid/preview/5173/');
    Object.defineProperty(req, 'mode', { value: 'navigate' });
    Object.defineProperty(req, 'destination', { value: 'iframe' });
    let respPromise: Promise<Response> | undefined;
    for (const listener of fetchListeners) {
      listener({
        request: req,
        clientId: '',
        resultingClientId: 'iframe-guest',
        waitUntil: () => {},
        respondWith(p: Promise<Response>) {
          respPromise = p;
        },
      });
    }
    await respPromise;

    const replyPort = { postMessage: vi.fn(), close: vi.fn() };
    const pingEvent = {
      data: {
        type: SW_PING,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      },
      source: { id: 'iframe-guest', postMessage: vi.fn() },
      ports: [replyPort],
    } as unknown as ExtendableMessageEvent;
    for (const listener of messageListeners) listener(pingEvent);

    const pong = replyPort.postMessage.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(pong.type).toBe(SW_PONG);
    expect(pong.transportErrorToken).toBeUndefined();
  });
});

describe('service-worker claim', () => {
  it('claims its clients when a page of its protocol versions asks, and only then', async () => {
    const messageListeners = await loadMessageListeners();
    const { clients } = globalThis.self as unknown as { clients: { claim: () => Promise<void> } };
    const waitUntil = vi.fn();
    const send = (data: unknown): void => {
      for (const listener of messageListeners)
        listener({ data, ports: [], waitUntil } as unknown as ExtendableMessageEvent);
    };
    send(null);
    send({ type: 'other' });
    const claim = {
      type: SW_CLAIM,
      frameVersion: SW_FRAME_VERSION,
      routingVersion: SW_ROUTING_VERSION,
    };
    send({ type: SW_CLAIM });
    send({ ...claim, frameVersion: '999' });
    send({ ...claim, routingVersion: '999' });
    expect(clients.claim).not.toHaveBeenCalled();
    send(claim);
    expect(clients.claim).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });
});

describe("the stock service worker's parts", () => {
  it('states both, preview routing and the sync-fs bridge, in the sync-fs handshake answer', async () => {
    const messageListeners = await loadMessageListeners();
    const reply = new MessageChannel();
    const answer = new Promise<unknown>((resolve) => {
      reply.port1.onmessage = (event) => resolve(event.data);
    });
    for (const listener of messageListeners)
      listener({
        data: { type: 'rifty-sync-fs-open/v1', token: 'token' },
        source: { id: 'page' },
        ports: [reply.port2],
      } as unknown as ExtendableMessageEvent);
    expect(await answer).toEqual({
      endpoint: 'https://workbench.invalid/__rifty_sync_fs/page/token?answers=marked',
      parts: ['sync-fs', 'preview'],
    });
    reply.port1.close();
  });
});
