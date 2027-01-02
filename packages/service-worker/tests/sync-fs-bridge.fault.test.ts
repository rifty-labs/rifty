/**
 * Page side of the sync-fs bridge (ADR-0539, #914). `ServiceWorkerContainer`,
 * `ServiceWorkerRegistration` and `ServiceWorker` are absent browser APIs in Node.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPreviewInterceptor, installPreviewInterceptor } from '../src/preview-bridge.ts';
import { connectSyncFsBridge, installSyncFsInterceptor } from '../src/sync-fs-bridge.ts';

const OPEN = 'rifty-sync-fs-open/v1';
const REQUEST = 'rifty-sync-fs-request/v1';

function worker(answer = true): ServiceWorker & { opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    postMessage(message: { type: string; token: string }, transfer: MessagePort[]) {
      if (message.type !== OPEN) return;
      opened.push(message.token);
      if (answer) transfer[0]?.postMessage({ endpoint: `https://h/rifty/x/${message.token}` });
    },
  } as unknown as ServiceWorker & { opened: string[] };
}

function container(controller: ServiceWorker | null = null) {
  return Object.assign(new EventTarget(), { controller }) as EventTarget & {
    controller: ServiceWorker | null;
  };
}

function request(target: EventTarget, source: ServiceWorker, token: string): MessagePort {
  const reply = new MessageChannel();
  target.dispatchEvent(
    Object.assign(new Event('message'), {
      source,
      data: { type: REQUEST, token, bytes: new Uint8Array([1]), caller: 'c' },
      ports: [reply.port2],
    }),
  );
  return reply.port1;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('connectSyncFsBridge with a registration (page outside the scope)', () => {
  it('opens through registration.active without a controller', async () => {
    const active = worker();
    const page = container();
    const seen: string[] = [];
    const bridge = await connectSyncFsBridge(
      (_bytes, reply, caller) => {
        seen.push(caller);
        reply.close();
      },
      page as unknown as ServiceWorkerContainer,
      { active } as ServiceWorkerRegistration,
    );
    expect(bridge.endpoint).toBe(`https://h/rifty/x/${active.opened[0]}`);
    request(page, worker(), active.opened[0]!).close();
    request(page, active, active.opened[0]!).close();
    expect(seen).toEqual(['c']);
    bridge.dispose();
  });

  it('follows an SW update: the new active worker is the peer, the old one is not', async () => {
    const first = worker();
    const registration = { active: first as ServiceWorker };
    const page = container();
    const onRequest = vi.fn((_bytes: Uint8Array, reply: MessagePort) => reply.close());
    const bridge = await connectSyncFsBridge(
      onRequest,
      page as unknown as ServiceWorkerContainer,
      registration as ServiceWorkerRegistration,
    );
    const next = worker();
    registration.active = next;
    request(page, first, first.opened[0]!).close();
    expect(onRequest).not.toHaveBeenCalled();
    request(page, next, first.opened[0]!).close();
    expect(onRequest).toHaveBeenCalledOnce();
    bridge.dispose();
  });

  it('rejects at once when the registration has no active worker', async () => {
    await expect(
      connectSyncFsBridge(
        () => {},
        container() as unknown as ServiceWorkerContainer,
        { active: null } as ServiceWorkerRegistration,
      ),
    ).rejects.toThrow('rifty Service Worker is not active');
  });

  it('rejects when the active worker never answers the handshake', async () => {
    vi.useFakeTimers();
    const opening = connectSyncFsBridge(
      () => {},
      container() as unknown as ServiceWorkerContainer,
      { active: worker(false) } as ServiceWorkerRegistration,
    );
    const settled = expect(opening).rejects.toThrow(
      'rifty Service Worker child-process handshake timed out',
    );
    await vi.advanceTimersByTimeAsync(3000);
    await settled;
  });
});

describe('connectSyncFsBridge without a registration (default scope)', () => {
  it('still requires a controller', async () => {
    vi.useFakeTimers();
    const opening = connectSyncFsBridge(() => {}, container() as unknown as ServiceWorkerContainer);
    const settled = expect(opening).rejects.toThrow('no controlling rifty Service Worker');
    await vi.advanceTimersByTimeAsync(3000);
    await settled;
  });
});

describe("connectSyncFsBridge reads the SW's parts from the handshake's answer", () => {
  const answering = (answer: Record<string, unknown>) =>
    ({
      postMessage(message: { type: string; token: string }, transfer: MessagePort[]) {
        if (message.type === OPEN)
          transfer[0]?.postMessage({ endpoint: `https://h/x/${message.token}`, ...answer });
      },
    }) as unknown as ServiceWorker;
  const open = (answer: Record<string, unknown>) =>
    connectSyncFsBridge(
      () => {},
      container() as unknown as ServiceWorkerContainer,
      { active: answering(answer) } as ServiceWorkerRegistration,
    );

  it('routes previews unless it says it does not; an SW from before the split says nothing', async () => {
    const routes = async (answer: Record<string, unknown>) => {
      const bridge = await open(answer);
      bridge.dispose();
      return bridge.routesPreview;
    };
    expect(await routes({})).toBe(true);
    expect(await routes({ parts: ['sync-fs', 'preview'] })).toBe(true);
    expect(await routes({ parts: ['sync-fs'] })).toBe(false);
  });

  it('refuses parts that are not a list of names', async () => {
    for (const parts of ['preview', [1], null])
      await expect(open({ parts })).rejects.toThrow('invalid child-process handshake');
  });
});

describe('installSyncFsInterceptor states the parts installed on its scope', () => {
  const composed = () =>
    Object.assign(new EventTarget(), {
      registration: { scope: 'https://h/' },
      location: { href: 'https://h/sw.js', origin: 'https://h' },
      caches: { open: async () => ({ match: async () => undefined, put: async () => {} }) },
      clients: { matchAll: async () => [], get: async () => undefined },
    }) as unknown as ServiceWorkerGlobalScope;
  /** What the page reads from a real SW side's answer. */
  const routes = async (scope: ServiceWorkerGlobalScope) => {
    const active = {
      postMessage: (data: unknown, ports: MessagePort[]) =>
        scope.dispatchEvent(
          Object.assign(new Event('message'), { data, ports, source: { id: 'page' } }),
        ),
    };
    const bridge = await connectSyncFsBridge(
      () => {},
      container() as unknown as ServiceWorkerContainer,
      { active } as unknown as ServiceWorkerRegistration,
    );
    bridge.dispose();
    return bridge.routesPreview;
  };

  it('without preview routing the page is told there is none', async () => {
    const scope = composed();
    installSyncFsInterceptor(scope);
    expect(await routes(scope)).toBe(false);
  });

  it.each([
    ['createPreviewInterceptor', createPreviewInterceptor],
    [
      'installPreviewInterceptor',
      (scope: ServiceWorkerGlobalScope) => {
        const teardown = installPreviewInterceptor(scope);
        return { teardown };
      },
    ],
  ])('%s before or after it: preview, until its teardown', async (_name, install) => {
    for (const previewFirst of [true, false]) {
      const scope = composed();
      if (!previewFirst) installSyncFsInterceptor(scope);
      const preview = install(scope);
      if (previewFirst) installSyncFsInterceptor(scope);
      expect(await routes(scope)).toBe(true);
      preview.teardown();
      expect(await routes(scope)).toBe(false);
    }
  });

  it('a list a host still hands (JS) does not count', async () => {
    const scope = composed();
    const install = installSyncFsInterceptor as (...args: unknown[]) => void;
    install(scope, ['sync-fs', 'preview']);
    expect(await routes(scope)).toBe(false);
  });
});

describe('installSyncFsInterceptor marks every answer as the SW', () => {
  const scopeUrl = 'https://h/rifty/';
  function swScope(owner: ((port: MessagePort) => void) | null) {
    const target = Object.assign(new EventTarget(), {
      registration: { scope: scopeUrl },
      clients: {
        get: async () =>
          owner === null
            ? undefined
            : {
                type: 'window',
                postMessage: (_message: unknown, [port]: MessagePort[]) => owner(port!),
              },
      },
    });
    installSyncFsInterceptor(target as unknown as ServiceWorkerGlobalScope);
    return (path: string, method = 'POST'): Promise<Response> => {
      let answer: Promise<Response> | undefined;
      target.dispatchEvent(
        Object.assign(new Event('fetch'), {
          request: new Request(new URL(path, scopeUrl), {
            method,
            ...(method === 'POST' ? { body: new Uint8Array([1]) } : {}),
          }),
          respondWith: (response: Promise<Response>) => {
            answer = response;
          },
        }),
      );
      if (answer === undefined) throw new Error('not intercepted');
      return answer;
    };
  }
  const route = '__rifty_sync_fs/client/token';

  it('says so in the endpoint it hands out', async () => {
    const target = Object.assign(new EventTarget(), { registration: { scope: scopeUrl } });
    installSyncFsInterceptor(target as unknown as ServiceWorkerGlobalScope);
    const channel = new MessageChannel();
    const endpoint = new Promise<string>((resolve) => {
      channel.port1.onmessage = (event) => resolve(event.data.endpoint);
    });
    target.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { type: OPEN, token: 'token' },
        source: { id: 'client' },
        ports: [channel.port2],
      }),
    );
    expect(await endpoint).toBe(`${scopeUrl}${route}?answers=marked`);
    channel.port1.close();
  });

  it.each([
    ['owner bytes', 200, (port: MessagePort) => port.postMessage(new Uint8Array([7]))],
    ['owner error', 502, (port: MessagePort) => port.postMessage({ error: 'boom' })],
    ['owner gone', 503, null],
  ] as const)('%s → %i', async (_name, status, owner) => {
    const response = await swScope(owner)(route);
    expect(response.status).toBe(status);
    expect(response.headers.get('Rifty-Sync-Fs')).toBe('v1');
  });

  it('invalid route → 400', async () => {
    const response = await swScope(null)(route, 'GET');
    expect(response.status).toBe(400);
    expect(response.headers.get('Rifty-Sync-Fs')).toBe('v1');
  });

  it('silent owner → 504', async () => {
    vi.useFakeTimers();
    const answer = swScope(() => {})(route);
    await vi.advanceTimersByTimeAsync(30_000);
    const response = await answer;
    expect(response.status).toBe(504);
    expect(response.headers.get('Rifty-Sync-Fs')).toBe('v1');
  });
});
