import { once } from 'node:events';
import { MessageChannel } from 'node:worker_threads';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  type PreviewBridgeOptions,
  type PreviewHandler,
  createPreviewInterceptor,
  setupPreviewBridge,
} from '../src/preview-bridge.ts';
import {
  SW_FRAME_VERSION,
  SW_PREVIEW_GOODBYE,
  SW_PREVIEW_READY,
  SW_PREVIEW_REQUEST,
  SW_ROUTING_VERSION,
} from '../src/protocol.ts';
/**
 * Tests for the main-thread side of the preview-bridge handshake — verifying
 * that `setupPreviewBridge`:
 *   1. posts `rifty:preview:ready` (with both frame and routing versions) to
 *      the active SW controller on init, and `rifty:preview:goodbye` on
 *      teardown;
 *   2. stamps both versions onto outgoing response frames the SW will
 *      consume;
 *   3. rejects mismatched frame OR routing version independently (ADR-0040).
 */
import { memoryCaches } from './memory-caches.ts';

interface MockSwClient {
  id: string;
  type: ClientTypes;
  postMessage: ReturnType<typeof vi.fn>;
}

interface MockSwScope {
  clients: { matchAll: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
  listeners: Record<string, ((event: unknown) => void)[]>;
  addEventListener: (type: string, fn: (event: unknown) => void) => void;
  removeEventListener: (type: string, fn: (event: unknown) => void) => void;
  fetch: (url: string, init?: RequestInit & { clientId?: string }) => Promise<Response>;
  postMessage: (data: unknown, source: MockSwClient) => void;
}

function makeSwScope(clients: MockSwClient[]): MockSwScope {
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  return {
    caches: memoryCaches(),
    clients: {
      matchAll: vi.fn(async (opts?: { type?: ClientTypes }) => {
        if (!opts?.type) return clients;
        return clients.filter((c) => c.type === opts.type);
      }),
      get: vi.fn(async (id: string) => clients.find((c) => c.id === id)),
    },
    listeners,
    addEventListener(type, fn): void {
      const arr = listeners[type] ?? [];
      arr.push(fn);
      listeners[type] = arr;
    },
    removeEventListener(type, fn): void {
      const arr = listeners[type];
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i !== -1) arr.splice(i, 1);
    },
    async fetch(url, init): Promise<Response> {
      const fetchListeners = listeners.fetch ?? [];
      let response: Promise<Response> | undefined;
      const { clientId, ...requestInit } = init ?? {};
      const event = {
        request: new Request(url, requestInit),
        clientId: clientId ?? '',
        resultingClientId: '',
        waitUntil: () => {},
        respondWith(p: Promise<Response>): void {
          response = p;
        },
      };
      for (const fn of fetchListeners) fn(event);
      if (!response) throw new Error('respondWith never called');
      return response;
    },
    postMessage(data, source): void {
      for (const fn of listeners.message ?? []) fn({ data, source, waitUntil: () => {} });
    },
  };
}

type NavigatorListener = (event: unknown) => void | Promise<void>;

function installNavigator(): {
  setController: (controller: { postMessage: ReturnType<typeof vi.fn> }) => void;
  controller: { postMessage: ReturnType<typeof vi.fn> };
  listeners: Record<string, NavigatorListener[]>;
  registration: { installing: object | null; waiting: object | null };
  restore: () => void;
} {
  const controller = {
    postMessage: vi.fn<(message: unknown, transfer?: Transferable[]) => void>(),
  };
  let currentController = controller;
  const listeners: Record<string, NavigatorListener[]> = {};
  const registration: { installing: object | null; waiting: object | null } = {
    installing: null,
    waiting: null,
  };
  const sw = {
    getRegistration: async () => registration,
    get controller(): { postMessage: ReturnType<typeof vi.fn> } {
      return currentController;
    },
    addEventListener: vi.fn((type: string, fn: NavigatorListener) => {
      const arr = listeners[type] ?? [];
      arr.push(fn);
      listeners[type] = arr;
    }),
    removeEventListener: vi.fn((type: string, fn: NavigatorListener) => {
      const arr = listeners[type];
      if (arr) arr.splice(arr.indexOf(fn), 1);
    }),
  };
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { serviceWorker: sw },
  });
  return {
    controller,
    setController(next): void {
      currentController = next;
    },
    listeners,
    registration,
    restore(): void {
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
      else Reflect.deleteProperty(globalThis, 'navigator');
    },
  };
}

async function previewReplies(
  handler: PreviewHandler,
  {
    port = 3000,
    frameVersion = SW_FRAME_VERSION,
    routingVersion = SW_ROUTING_VERSION,
  }: { port?: number; frameVersion?: string; routingVersion?: string } = {},
  options?: PreviewBridgeOptions,
): Promise<unknown[]> {
  const env = installNavigator();
  // Vitest runs these cleanups even if the listener exceeds the test timeout.
  onTestFinished(env.restore);
  onTestFinished(setupPreviewBridge(handler, options));
  const { port1, port2 } = new MessageChannel();
  onTestFinished(() => {
    port1.close();
    port2.close();
  });

  const replies: unknown[] = [];
  port1.on('message', (data: unknown) => replies.push(data));
  const closed = once(port1, 'close');
  const messageFn = env.listeners.message?.[0];
  expect(messageFn).toBeDefined();
  await messageFn!({
    data: {
      type: SW_PREVIEW_REQUEST,
      requestId: 1,
      frameVersion,
      routingVersion,
      request: { port, url: 'http://preview.local/', method: 'GET', headers: {} },
    },
    ports: [port2],
  });

  // After the listener settles, the marker follows every reply and proves the port stayed open.
  port2.postMessage('end');
  port2.close();
  await closed;
  expect(replies.pop()).toBe('end');
  return replies;
}

async function okResponse() {
  return { status: 200, statusText: 'OK', headers: {}, body: null };
}

describe('main-thread setupPreviewBridge handshake', () => {
  it('posts rifty:preview:ready with frame+routing versions on init and goodbye on teardown', () => {
    const env = installNavigator();
    try {
      const teardown = setupPreviewBridge(async () => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        body: null,
      }));
      expect(env.controller.postMessage).toHaveBeenCalledTimes(1);
      expect(env.controller.postMessage).toHaveBeenCalledWith({
        type: SW_PREVIEW_READY,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      });
      teardown();
      expect(env.controller.postMessage).toHaveBeenCalledTimes(2);
      expect(env.controller.postMessage).toHaveBeenNthCalledWith(2, {
        type: SW_PREVIEW_GOODBYE,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      });
    } finally {
      env.restore();
    }
  });

  it('reposts rifty:preview:ready when a new service worker takes control', () => {
    const env = installNavigator();
    try {
      const teardown = setupPreviewBridge(async () => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        body: null,
      }));
      expect(env.controller.postMessage).toHaveBeenCalledTimes(1);
      const controllerChange = env.listeners.controllerchange?.[0];
      expect(controllerChange).toBeDefined();
      const nextController = {
        postMessage: vi.fn<(message: unknown, transfer?: Transferable[]) => void>(),
      };
      env.setController(nextController);
      controllerChange!({});
      expect(env.controller.postMessage).toHaveBeenCalledTimes(1);
      expect(nextController.postMessage).toHaveBeenCalledTimes(1);
      expect(nextController.postMessage).toHaveBeenCalledWith({
        type: SW_PREVIEW_READY,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      });
      teardown();
      // Teardown posts goodbye once and removes the controllerchange listener.
      expect(nextController.postMessage).toHaveBeenCalledTimes(2);
      expect(env.listeners.controllerchange ?? []).toHaveLength(0);
    } finally {
      env.restore();
    }
  });

  it('keeps advertising readiness so a restarted service worker global can rebuild state', () => {
    vi.useFakeTimers();
    const env = installNavigator();
    try {
      const teardown = setupPreviewBridge(async () => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        body: null,
      }));
      expect(env.controller.postMessage).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1_000);
      expect(env.controller.postMessage).toHaveBeenCalledTimes(2);
      expect(env.controller.postMessage).toHaveBeenNthCalledWith(2, {
        type: SW_PREVIEW_READY,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      });
      teardown();
      vi.advanceTimersByTime(3_000);
      expect(env.controller.postMessage).toHaveBeenCalledTimes(3);
    } finally {
      env.restore();
      vi.useRealTimers();
    }
  });

  it('[fault: observable-order] posts nothing to a controller that makes way for a newer worker; the next one hears at once (#2065)', async () => {
    vi.useFakeTimers();
    const env = installNavigator();
    try {
      const teardown = setupPreviewBridge(async () => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        body: null,
      }));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(env.controller.postMessage).toHaveBeenCalledTimes(2);
      const next = {
        postMessage: vi.fn<(message: unknown, transfer?: Transferable[]) => void>(),
      };
      env.registration.installing = next;
      await vi.advanceTimersByTimeAsync(2_000);
      env.registration.installing = null;
      env.registration.waiting = next;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(env.controller.postMessage).toHaveBeenCalledTimes(2);
      // Attributes the browser may set after the change: the waiting one is the controller now.
      env.setController(next);
      env.listeners.controllerchange![0]!({});
      expect(next.postMessage).toHaveBeenCalledTimes(1);
      env.registration.waiting = null;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(next.postMessage).toHaveBeenCalledTimes(2);
      teardown();
    } finally {
      env.restore();
      vi.useRealTimers();
    }
  });

  it('[fault: peer-death] a newer worker that goes on waiting: the beat is back, a controller started again learns the ports', async () => {
    vi.useFakeTimers();
    const env = installNavigator();
    try {
      const teardown = setupPreviewBridge(async () => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        body: null,
      }));
      await vi.advanceTimersByTimeAsync(0);
      env.registration.waiting = {};
      await vi.advanceTimersByTimeAsync(1_000);
      expect(env.controller.postMessage).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(env.controller.postMessage).toHaveBeenCalledTimes(3);
      teardown();
      expect(env.controller.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: SW_PREVIEW_GOODBYE }),
      );
    } finally {
      env.restore();
      vi.useRealTimers();
    }
  });

  it.each([1, 500, 999])(
    '[fault: observable-order] a deploy over one that goes on waiting, %i ms after a beat: silent for a beat of its own, goodbye too',
    async (phase) => {
      vi.useFakeTimers();
      const env = installNavigator();
      try {
        const bridge = () =>
          setupPreviewBridge(async () => ({
            status: 200,
            statusText: 'OK',
            headers: {},
            body: null,
          }));
        const teardown = bridge();
        const tornInSwap = bridge();
        await vi.advanceTimersByTimeAsync(0);
        env.registration.waiting = {};
        await vi.advanceTimersByTimeAsync(3_000 + phase);
        env.controller.postMessage.mockClear();
        env.registration.waiting = {};
        tornInSwap();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(env.controller.postMessage).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(env.controller.postMessage).toHaveBeenCalledTimes(1);
        teardown();
      } finally {
        env.restore();
        vi.useRealTimers();
      }
    },
  );

  it('a controller that comes while the next worker installs already hears at once', async () => {
    vi.useFakeTimers();
    const env = installNavigator();
    try {
      const teardown = setupPreviewBridge(async () => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        body: null,
      }));
      await vi.advanceTimersByTimeAsync(0);
      const next = {
        postMessage: vi.fn<(message: unknown, transfer?: Transferable[]) => void>(),
      };
      env.registration.installing = {};
      env.setController(next);
      env.listeners.controllerchange![0]!({});
      expect(next.postMessage).toHaveBeenCalledTimes(1);
      teardown();
    } finally {
      env.restore();
      vi.useRealTimers();
    }
  });

  it('a newer worker that fails to install: the beat goes on to the controller', async () => {
    vi.useFakeTimers();
    const env = installNavigator();
    try {
      const teardown = setupPreviewBridge(async () => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        body: null,
      }));
      await vi.advanceTimersByTimeAsync(0);
      env.registration.installing = {};
      await vi.advanceTimersByTimeAsync(1_000);
      expect(env.controller.postMessage).toHaveBeenCalledTimes(1);
      env.registration.installing = null;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(env.controller.postMessage).toHaveBeenCalledTimes(2);
      teardown();
    } finally {
      env.restore();
      vi.useRealTimers();
    }
  });

  it('heartbeat repopulates a fresh SW interceptor registry after global restart', async () => {
    vi.useFakeTimers();
    const pageClient: MockSwClient = {
      id: 'page-A',
      type: 'window',
      postMessage: vi.fn<(message: unknown, transfer: Transferable[]) => void>(),
    };
    let activeScope = makeSwScope([pageClient]);
    const controller = {
      postMessage: vi.fn((message: unknown) => {
        activeScope.postMessage(message, pageClient);
      }),
    };
    const env = installNavigator();
    env.setController(controller);
    let interceptor = createPreviewInterceptor(activeScope as unknown as ServiceWorkerGlobalScope, {
      timeoutMs: 3_000,
    });
    try {
      const teardown = setupPreviewBridge(async () => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        body: null,
      }));
      try {
        expect(controller.postMessage).toHaveBeenCalledTimes(1);
        // Simulate browser restarting the SW global: old in-memory ready
        // registry disappears, page bridge remains mounted.
        interceptor.teardown();
        activeScope = makeSwScope([pageClient]);
        interceptor = createPreviewInterceptor(activeScope as unknown as ServiceWorkerGlobalScope, {
          timeoutMs: 3_000,
        });
        const responsePromise = activeScope.fetch('http://x/preview/3000/path', {
          clientId: 'page-A',
        });
        await Promise.resolve();
        expect(pageClient.postMessage).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1_000);
        await Promise.resolve();
        await Promise.resolve();
        expect(pageClient.postMessage).toHaveBeenCalledTimes(1);
        const [, transfer] = pageClient.postMessage.mock.calls[0]!;
        const replyPort = (transfer as MessagePort[])[0]!;
        replyPort.postMessage({ status: 200, statusText: 'OK', headers: {}, body: null });
        expect((await responsePromise).status).toBe(200);
      } finally {
        teardown();
      }
    } finally {
      interceptor.teardown();
      env.restore();
      vi.useRealTimers();
    }
  });

  it('includes claimed ports and owner token on ready, heartbeat, controllerchange, and goodbye', () => {
    vi.useFakeTimers();
    const env = installNavigator();
    try {
      const teardown = setupPreviewBridge(
        async () => ({
          status: 200,
          statusText: 'OK',
          headers: {},
          body: null,
        }),
        { ports: [5174], ownerToken: 'owner-A' },
      );
      expect(env.controller.postMessage).toHaveBeenLastCalledWith({
        type: SW_PREVIEW_READY,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
        ports: [5174],
        ownerToken: 'owner-A',
      });
      vi.advanceTimersByTime(1_000);
      expect(env.controller.postMessage).toHaveBeenLastCalledWith({
        type: SW_PREVIEW_READY,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
        ports: [5174],
        ownerToken: 'owner-A',
      });
      env.listeners.controllerchange?.[0]?.({});
      expect(env.controller.postMessage).toHaveBeenLastCalledWith({
        type: SW_PREVIEW_READY,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
        ports: [5174],
        ownerToken: 'owner-A',
      });
      teardown();
      expect(env.controller.postMessage).toHaveBeenLastCalledWith({
        type: SW_PREVIEW_GOODBYE,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
        ports: [5174],
        ownerToken: 'owner-A',
      });
    } finally {
      env.restore();
      vi.useRealTimers();
    }
  });

  it('echoes both frame and routing versions in dispatched response frames', async () => {
    const handler = vi.fn(async () => ({
      status: 201,
      statusText: 'Created',
      headers: { 'x-test': '1' },
      body: new Uint8Array([1, 2, 3]),
    }));
    const replies = await previewReplies(handler);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(replies).toStrictEqual([
      {
        status: 201,
        statusText: 'Created',
        headers: { 'x-test': '1' },
        body: new Uint8Array([1, 2, 3]),
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      },
    ]);
  });

  it('does not let a port-scoped bridge answer requests for another port', async () => {
    const handler = vi.fn(okResponse);
    const replies = await previewReplies(handler, { port: 4173 }, { ports: [5174] });
    expect(handler).not.toHaveBeenCalled();
    expect(replies).toStrictEqual([]);
  });

  it('rejects a SW_PREVIEW_REQUEST with mismatched frame version without calling the handler', async () => {
    const handler = vi.fn(okResponse);
    const replies = await previewReplies(handler, { frameVersion: '999' });
    expect(handler).not.toHaveBeenCalled();
    expect(replies).toStrictEqual([
      {
        error: {
          kind: 'PROTOCOL_VERSION_MISMATCH',
          expected: { frame: SW_FRAME_VERSION, routing: SW_ROUTING_VERSION },
          got: { frame: '999', routing: SW_ROUTING_VERSION },
          message: expect.any(String),
        },
      },
    ]);
  });

  it('rejects a SW_PREVIEW_REQUEST with mismatched routing version only (frame matches)', async () => {
    const handler = vi.fn(okResponse);
    const replies = await previewReplies(handler, { routingVersion: '999' });
    expect(handler).not.toHaveBeenCalled();
    expect(replies).toStrictEqual([
      {
        error: {
          kind: 'PROTOCOL_VERSION_MISMATCH',
          expected: { frame: SW_FRAME_VERSION, routing: SW_ROUTING_VERSION },
          got: { frame: SW_FRAME_VERSION, routing: '999' },
          message: expect.any(String),
        },
      },
    ]);
  });
});
