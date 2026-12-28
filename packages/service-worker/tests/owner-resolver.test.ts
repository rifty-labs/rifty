import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirstWindowOwnerBinding } from '../src/owner-binding-window.ts';
import { FirstWindowOwnerResolver, type PreviewOwnerResolver } from '../src/owner-resolver.ts';
import { createPreviewInterceptor } from '../src/preview-bridge.ts';
import type { PreviewOwnerBinding } from '../src/preview-owner-binding.ts';
import { SW_FRAME_VERSION, SW_PREVIEW_READY, SW_ROUTING_VERSION } from '../src/protocol.ts';
/**
 * Tests for `PreviewOwnerResolver` strategy — the legacy window-resolver seam
 * that still backs `FirstWindowOwnerBinding`.
 *
 * `FirstWindowOwnerResolver` preserves the historical window behaviour:
 * prefer the `event.clientId`, then fall back once per scope to the first
 * controlled window when the id is empty. A caller may give the window binding a
 * resolver of its own, or the interceptor a binding of its own.
 */
import { memoryCaches } from './memory-caches.ts';

interface MockClient {
  id: string;
  type?: ClientTypes;
  postMessage: ReturnType<typeof vi.fn>;
}

function makeMockClient(id: string, type: ClientTypes = 'window'): MockClient {
  return {
    id,
    type,
    postMessage: vi.fn<(message: unknown, transfer: Transferable[]) => void>(),
  };
}

interface MockClients {
  get: ReturnType<typeof vi.fn>;
  matchAll: ReturnType<typeof vi.fn>;
}

function makeMockClients(clients: MockClient[]): MockClients {
  return {
    get: vi.fn(async (id: string) => clients.find((c) => c.id === id)),
    matchAll: vi.fn(async (opts?: { type?: ClientTypes; includeUncontrolled?: boolean }) => {
      const want = opts?.type;
      if (!want) return clients;
      return clients.filter((c) => c.type === want);
    }),
  };
}

function makeRequest(url = 'http://x/preview/3000/'): Request {
  return new Request(url);
}

describe('FirstWindowOwnerResolver', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('returns the client matching the supplied clientId when present', async () => {
    const a = makeMockClient('client-A');
    const b = makeMockClient('client-B');
    const clients = makeMockClients([a, b]) as unknown as Clients;
    const resolver = new FirstWindowOwnerResolver();
    const scope = { clients } as unknown as ServiceWorkerGlobalScope;
    const owner = await resolver.resolveOwner(scope, makeRequest(), 'client-B');
    expect(owner?.id).toBe('client-B');
    // No fallback path → no console.warn
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('falls back to the first controlled window when clientId is null', async () => {
    const a = makeMockClient('client-A');
    const b = makeMockClient('client-B');
    const clients = makeMockClients([a, b]) as unknown as Clients;
    const resolver = new FirstWindowOwnerResolver();
    const scope = { clients } as unknown as ServiceWorkerGlobalScope;
    const owner = await resolver.resolveOwner(scope, makeRequest(), null);
    expect(owner?.id).toBe('client-A');
    // First fallback warns once
    expect(warnSpy).toHaveBeenCalledTimes(1);
    // Same scope: no second warning
    const owner2 = await resolver.resolveOwner(scope, makeRequest(), null);
    expect(owner2?.id).toBe('client-A');
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('ignores non-window clients in the fallback path', async () => {
    const sw = makeMockClient('sw-self', 'worker');
    const win = makeMockClient('client-W', 'window');
    const clients = makeMockClients([sw, win]) as unknown as Clients;
    const resolver = new FirstWindowOwnerResolver();
    const scope = { clients } as unknown as ServiceWorkerGlobalScope;
    const owner = await resolver.resolveOwner(scope, makeRequest(), null);
    expect(owner?.id).toBe('client-W');
  });

  it('returns null when no window clients exist and no clientId given', async () => {
    const sw = makeMockClient('sw-self', 'worker');
    const clients = makeMockClients([sw]) as unknown as Clients;
    const resolver = new FirstWindowOwnerResolver();
    const scope = { clients } as unknown as ServiceWorkerGlobalScope;
    const owner = await resolver.resolveOwner(scope, makeRequest(), null);
    expect(owner).toBeNull();
  });
});

describe('FirstWindowOwnerBinding with a custom resolver', () => {
  it('serves by the window the resolver names, and refuses its Worker', async () => {
    const [first, named] = [makeMockClient('client-A'), makeMockClient('client-B')];
    const clients = makeMockClients([first, named]) as unknown as Clients;
    const scope = { clients } as unknown as ServiceWorkerGlobalScope;
    const ownerBy = async (owner: MockClient) => {
      const resolver: PreviewOwnerResolver = {
        resolveOwner: async () => owner as unknown as Client,
      };
      const binding = new FirstWindowOwnerBinding({ resolver });
      return binding.resolveOwner(scope, makeRequest(), null, 3000);
    };
    expect((await ownerBy(named))?.id).toBe('client-B');
    expect(await ownerBy(makeMockClient('worker-1', 'worker'))).toBeNull();
  });
});

describe('createPreviewInterceptor with custom PreviewOwnerBinding', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('routes preview fetches through the explicit binding the caller supplied', async () => {
    // A binding that returns a non-window client, proving the seam: the
    // route-preview path uses whatever the binding returns, not its own
    // baked-in client lookup.
    const workerClient = makeMockClient('worker-1', 'worker');
    const readiness = new FirstWindowOwnerBinding();
    const binding: PreviewOwnerBinding = {
      resolveOwner: vi.fn(async () => workerClient as unknown as Client),
      subscribeReadiness: (sw) => readiness.subscribeReadiness(sw),
    };
    const listeners: Record<string, ((event: unknown) => void)[]> = {};
    const scope = {
      caches: memoryCaches(),
      clients: makeMockClients([workerClient]),
      addEventListener(type: string, fn: (event: unknown) => void): void {
        const arr = listeners[type] ?? [];
        arr.push(fn);
        listeners[type] = arr;
      },
      removeEventListener(type: string, fn: (event: unknown) => void): void {
        const arr = listeners[type];
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i !== -1) arr.splice(i, 1);
      },
    } as unknown as ServiceWorkerGlobalScope;

    const interceptor = createPreviewInterceptor(scope, {
      timeoutMs: 3_000,
      binding,
    });

    // The registry-internal ready-handshake path needs the worker client to
    // post `ready` for the request to be dispatched. Reuse the message
    // handler the interceptor installed.
    const messageHandlers = listeners.message ?? [];
    expect(messageHandlers.length).toBeGreaterThan(0);
    for (const messageHandler of messageHandlers) {
      messageHandler({
        data: {
          type: SW_PREVIEW_READY,
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
        },
        source: workerClient,
      });
    }

    // Fire a /preview/* fetch, give the routePreview promise chain time to
    // run the caller-supplied binding.
    const fetchHandler = listeners.fetch?.[0];
    expect(fetchHandler).toBeDefined();
    let respPromise: Promise<Response> | undefined;
    fetchHandler!({
      request: new Request('http://x/preview/3000/'),
      clientId: '',
      resultingClientId: '',
      waitUntil: () => {},
      respondWith(p: Promise<Response>): void {
        respPromise = p;
      },
    });
    expect(respPromise).toBeDefined();
    for (let i = 0; i < 24; i += 1) {
      await Promise.resolve();
    }

    // The binding was consulted exactly once for this fetch.
    expect(binding.resolveOwner).toHaveBeenCalledTimes(1);
    // The seam fed our non-window client to routePreview, which then
    // postMessage'd it. The strategy works regardless of `Client.type`.
    expect(workerClient.postMessage).toHaveBeenCalledTimes(1);

    // Wrap up the in-flight response so vitest doesn't leak.
    const [, transfer] = workerClient.postMessage.mock.calls[0]!;
    const replyPort = (transfer as MessagePort[])[0]!;
    replyPort.postMessage({ status: 200, statusText: 'OK', headers: {}, body: null });
    const response = await respPromise!;
    expect(response.status).toBe(200);
    interceptor.teardown();
  });
});
