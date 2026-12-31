import { PREVIEW_TRANSPORT_ERROR_HEADER, isPreviewUpstreamResponse } from '@riftydev/io';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { PreviewBridgeOptions, PreviewHandler } from '../src/preview-bridge.ts';
/**
 * Fault rows: a preview request that meets a closing or closed server always settles.
 * Real interceptor + real page bridge; only the two browser message queues are supplied,
 * so a row holds one frame and closes the port between two steps.
 */
import { memoryCaches } from './memory-caches.ts';

type Listener = (event: unknown) => void;

function listeners() {
  const byType = new Map<string, Set<Listener>>();
  return {
    add: (type: string, fn: Listener): void => {
      byType.set(type, (byType.get(type) ?? new Set()).add(fn));
    },
    remove: (type: string, fn: Listener): void => {
      byType.get(type)?.delete(fn);
    },
    emit: (type: string, event: unknown): void => {
      for (const fn of [...(byType.get(type) ?? [])]) fn(event);
    },
  };
}

/** FIFO queue of one browser message hop; delivers at once unless held. */
function hop(deliver: (data: unknown, ports: readonly MessagePort[]) => void) {
  const queue: [unknown, readonly MessagePort[]][] = [];
  let held = false;
  const flush = (): void => {
    while (!held && queue.length > 0) deliver(...queue.shift()!);
  };
  return {
    queue,
    hold: (): void => {
      held = true;
    },
    release: (): void => {
      held = false;
      flush();
    },
    postMessage: (data: unknown, ports: readonly MessagePort[] = []): void => {
      queue.push([data, ports]);
      flush();
    },
  };
}

/** Each page load evaluates its own copy of the package. */
function loadPackage(): Promise<typeof import('../src/preview-bridge.ts')> {
  vi.resetModules();
  return import('../src/preview-bridge.ts');
}

/** `again`: not the first run of the Service Worker, which the browser stops after 30 s idle. */
async function harness({ again = false } = {}) {
  const { createPreviewInterceptor, setupPreviewBridge } = await loadPackage();
  const page = listeners();
  const worker = listeners();
  const toPage = hop((data, ports) => page.emit('message', { data, ports }));
  const client = { id: 'page', type: 'window', postMessage: toPage.postMessage };
  const toWorker = hop((data, ports) =>
    worker.emit('message', { data, ports, source: client, waitUntil: () => {} }),
  );
  const scope = {
    location: { origin: 'http://x' },
    caches: memoryCaches(),
    registration: { scope: 'http://x/', active: again ? {} : null },
    clients: { get: async () => client, matchAll: async () => [client] },
    addEventListener: worker.add,
    removeEventListener: worker.remove,
  };
  const transportErrorToken = 'revocation-sw-token';
  const interceptor = createPreviewInterceptor(scope as unknown as ServiceWorkerGlobalScope, {
    transportErrorToken,
  });
  const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      serviceWorker: {
        controller: { postMessage: toWorker.postMessage },
        getRegistration: async () => undefined,
        addEventListener: page.add,
        removeEventListener: page.remove,
      },
    },
  });
  onTestFinished(() => {
    interceptor.teardown();
    if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
  return {
    transportErrorToken,
    toPage,
    toWorker,
    mount(handler: PreviewHandler, options: PreviewBridgeOptions): () => void {
      const tearDown = setupPreviewBridge(handler, options);
      onTestFinished(tearDown);
      return tearDown;
    },
    fetch(port: number, init?: RequestInit): Promise<Response> {
      let response: Promise<Response> | undefined;
      worker.emit('fetch', {
        request: new Request(`http://x/preview/${String(port)}/`, init),
        clientId: 'page',
        resultingClientId: '',
        waitUntil: () => {},
        respondWith: (value: Promise<Response>) => {
          response = value;
        },
      });
      if (response === undefined) throw new Error('preview fetch was not intercepted');
      return response;
    },
  };
}

const answers =
  (text: string): PreviewHandler =>
  async () => ({
    status: 200,
    statusText: 'OK',
    headers: {},
    body: new TextEncoder().encode(text),
  });

/** A lost reply never settles: the row reds by its test timeout. */
async function outcome(response: Promise<Response>): Promise<string> {
  const settled = await response;
  return `${String(settled.status)} ${await settled.text()}`;
}

describe('[fault: observable-order] preview request against a closing server', () => {
  it('answers a request that overtakes the goodbye of its port', async () => {
    const h = await harness();
    const tearDown = h.mount(answers('live'), { ports: [5173] });
    expect(await outcome(h.fetch(5173))).toBe('200 live');

    h.toWorker.hold();
    tearDown();
    const overtaking = await h.fetch(5173);

    expect(overtaking.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER)).toBe(h.transportErrorToken);
    expect(isPreviewUpstreamResponse(overtaking, h.transportErrorToken)).toBe(false);
    expect(await outcome(Promise.resolve(overtaking))).toBe(
      '503 No client to serve preview port 5173',
    );
    expect(h.toWorker.queue).toHaveLength(1);
  });

  it('answers a request already on its way to the page when the port closes', async () => {
    const h = await harness();
    const tearDown = h.mount(answers('live'), { ports: [5173] });
    h.toPage.hold();
    const response = h.fetch(5173);
    await vi.waitFor(() => expect(h.toPage.queue).toHaveLength(1));
    tearDown();
    h.toPage.release();

    expect(await outcome(response)).toBe('503 No client to serve preview port 5173');
  });

  it('answers a request with a body when the port closes while the body is read', async () => {
    const h = await harness();
    const tearDown = h.mount(answers('live'), { ports: [5173] });
    let bodyRead = (): void => {};
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) =>
        new Promise<void>((resolve) => {
          bodyRead = () => {
            controller.close();
            resolve();
          };
        }),
    });
    const response = h.fetch(5173, { method: 'POST', body, duplex: 'half' } as RequestInit);
    await new Promise((resolve) => setTimeout(resolve));
    tearDown();
    bodyRead();

    expect(await outcome(response)).toBe('503 No client to serve preview port 5173');
  });

  it('hands the overtaking request to the bridge that took the port over', async () => {
    const h = await harness();
    const tearDown = h.mount(answers('old'), { ports: [5173] });
    h.toPage.hold();
    const response = h.fetch(5173);
    await vi.waitFor(() => expect(h.toPage.queue).toHaveLength(1));
    tearDown();
    h.mount(answers('new'), { ports: [5173] });
    h.toPage.release();

    expect(await outcome(response)).toBe('200 new');
  });

  it('leaves the request to a live bridge that serves every port', async () => {
    const h = await harness();
    h.mount(answers('every port'), {});
    const tearDown = h.mount(answers('old'), { ports: [5173] });
    h.toPage.hold();
    const response = h.fetch(5173);
    await vi.waitFor(() => expect(h.toPage.queue).toHaveLength(1));
    tearDown();
    h.toPage.release();

    expect(await outcome(response)).toBe('200 every port');
  });

  it('answers for a torn-down bridge that served every port', async () => {
    const h = await harness();
    const tearDown = h.mount(answers('every port'), {});
    h.toPage.hold();
    const response = h.fetch(5173);
    await vi.waitFor(() => expect(h.toPage.queue).toHaveLength(1));
    tearDown();
    h.toPage.release();

    expect(await outcome(response)).toBe('503 No client to serve preview port 5173');
  });

  it.each([
    ['the port its own bridge served', { ports: [5173] }],
    ['a port its own every-port bridge served', {}],
    ['a port it never served', { ports: [3000] }],
  ])('leaves to a live bridge of another package copy %s', async (_name, own) => {
    const h = await harness();
    h.mount(answers('old'), own)();
    const otherCopy = await loadPackage();
    onTestFinished(otherCopy.setupPreviewBridge(answers('other copy'), { ports: [5173] }));

    expect(await outcome(h.fetch(5173))).toBe('200 other copy');
  });

  it.each([
    ['its own copy', false],
    ['another package copy', true],
  ])(
    'lets a bridge that closes itself while serving a request answer it (%s)',
    async (_name, copy) => {
      const h = await harness();
      if (copy) h.mount(answers('old'), { ports: [3000] })();
      const setup = copy ? (await loadPackage()).setupPreviewBridge : h.mount;
      let release = (): void => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let serving = false;
      let tearDown = (): void => {};
      tearDown = setup(
        async () => {
          tearDown();
          serving = true;
          await released;
          return {
            status: 200,
            statusText: 'OK',
            headers: {},
            body: new TextEncoder().encode('last'),
          };
        },
        { ports: [5173] },
      );

      const response = h.fetch(5173);
      await vi.waitFor(() => expect(serving).toBe(true));
      // The page decides in the task after the dispatch: let it, then answer.
      await new Promise((resolve) => setTimeout(resolve));
      release();
      expect(await outcome(response)).toBe('200 last');
    },
  );

  it('serves every live port when a restarted Service Worker hears of one first', async () => {
    const h = await harness();
    h.toWorker.hold();
    h.mount(answers('five'), { ports: [5173] });
    h.mount(answers('three'), { ports: [3000] });
    const responses = [h.fetch(5173), h.fetch(3000)];
    await new Promise((resolve) => setTimeout(resolve));
    h.toWorker.queue.pop(); // the ready frame of 3000: not there yet
    h.toWorker.release();

    expect(await Promise.all(responses.map(outcome))).toEqual(['200 five', '200 three']);
  });

  it.each([
    [true, '200 three'],
    [false, '503 No client to serve preview port 3000'],
  ])(
    'a port its page has not named yet is waited for when the Service Worker runs again (%s): %s',
    async (again, seen) => {
      const h = await harness({ again });
      h.mount(answers('five'), { ports: [5173] });
      h.toWorker.hold();
      h.mount(answers('three'), { ports: [3000] });
      const waits = vi.spyOn(globalThis, 'setTimeout');
      onTestFinished(() => waits.mockRestore());
      const response = outcome(h.fetch(3000));
      const waited = vi.waitFor(() => expect(waits).toHaveBeenCalledWith(expect.any(Function), 50));
      await Promise.race([response, waited]);
      h.toWorker.release();
      expect(await response).toBe(seen);
    },
  );

  it('answers a request that waited for readiness and got another port', async () => {
    const h = await harness();
    const response = h.fetch(9999);
    await new Promise((resolve) => setTimeout(resolve));
    h.mount(answers('other'), { ports: [3000] });

    expect(await outcome(response)).toBe('503 No client to serve preview port 9999');
    expect(await outcome(h.fetch(3000))).toBe('200 other');
  });
});
