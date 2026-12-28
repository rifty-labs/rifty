import {
  PREVIEW_TRANSPORT_ERROR_HEADER,
  PREVIEW_TRANSPORT_ERROR_TIMING,
  isPreviewUpstreamResponse,
} from '@riftydev/io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPreviewInterceptor } from '../src/preview-bridge.ts';
import { SW_FRAME_VERSION, SW_PREVIEW_READY, SW_ROUTING_VERSION } from '../src/protocol.ts';
/**
 * Phase 1 of cross-tab-preview-routing: every preview ERROR response (503/502)
 * must carry CORP+COEP just like the success path, or a foreign tab embedding
 * the preview under page COEP credentialless (D-001) sees
 * ERR_BLOCKED_BY_RESPONSE instead of an honest 503 page.
 *
 * Mirrors the mock SW harness in `preview-handshake-sw.test.ts`: no ready owner
 * → route-preview 503s on the handshake timeout. The error response must expose
 * the same Cross-Origin-Embedder-Policy + Cross-Origin-Resource-Policy headers.
 */
import { memoryCaches } from './memory-caches.ts';

interface MockClient {
  id: string;
  type: ClientTypes;
  url?: string;
  postMessage: ReturnType<typeof vi.fn>;
}

interface MockScope {
  clients: { matchAll: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
  location: { origin: string };
  listeners: Record<string, ((event: unknown) => void)[]>;
  addEventListener: (type: string, fn: (event: unknown) => void) => void;
  removeEventListener: (type: string, fn: (event: unknown) => void) => void;
  fetch: (url: string, init?: { clientId?: string }) => Promise<Response>;
  postMessage: (data: unknown, source: MockClient) => void;
}

function dispatchFetchEvent(
  scope: MockScope,
  url: string,
  init?: { clientId?: string },
): Promise<Response> | undefined {
  const fetchListeners = scope.listeners.fetch ?? [];
  let response: Promise<Response> | undefined;
  const { clientId, ...requestInit } = init ?? {};
  const request = new Request(url, requestInit);
  const event = {
    request,
    clientId: clientId ?? '',
    resultingClientId: '',
    waitUntil: () => {},
    respondWith(p: Promise<Response>): void {
      response = p;
    },
  };
  for (const fn of fetchListeners) fn(event);
  return response;
}

function makeMockScope(clients: MockClient[]): MockScope {
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  return {
    caches: memoryCaches(),
    clients: {
      matchAll: vi.fn(async () => clients),
      get: vi.fn(async (id: string) => clients.find((c) => c.id === id)),
    },
    location: { origin: 'http://x' },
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
      const response = dispatchFetchEvent(this, url, init);
      if (!response) throw new Error('respondWith never called');
      return response;
    },
    postMessage(data, source): void {
      const messageListeners = listeners.message ?? [];
      const event = { data, source, waitUntil: () => {} };
      for (const fn of messageListeners) fn(event);
    },
  };
}

describe('preview error responses carry CORP + COEP', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('503 (no ready owner) response sets COEP credentialless + CORP cross-origin and SW nonce', async () => {
    // No ready owner: the named client never posts rifty:preview:ready, so
    // route-preview 503s on the handshake timeout. A foreign tab loading this
    // 503 under page COEP credentialless must NOT get ERR_BLOCKED_BY_RESPONSE.
    const token = 'test-sw-token-503';
    const scope = makeMockScope([{ id: 'client-A', type: 'window', postMessage: vi.fn() }]);
    const interceptor = createPreviewInterceptor(scope as unknown as ServiceWorkerGlobalScope, {
      timeoutMs: 3_000,
      transportErrorToken: token,
    });
    const responsePromise = scope.fetch('http://x/preview/3000/path', { clientId: 'client-A' });
    await vi.advanceTimersByTimeAsync(3_001);
    const response = await responsePromise;

    expect(response.status).toBe(503);
    expect(response.headers.get('Cross-Origin-Embedder-Policy')).toBe('credentialless');
    expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin');
    expect(response.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER)).toBe(token);
    expect(response.headers.get('server-timing')).toBe(PREVIEW_TRANSPORT_ERROR_TIMING);
    expect(isPreviewUpstreamResponse(response, token)).toBe(false);
    interceptor.teardown();
  });

  it('[fault: false-fallback] stamps SW nonce only on out-of-band transportError, leaving guest 403/503 headers untouched', async () => {
    const token = 'test-sw-token-upstream';
    const blockedBody =
      'Blocked request. This host ("evil.example") is not allowed.\n' +
      'To allow this host, add "evil.example" to `server.allowedHosts` in vite.config.js.';
    let mode: '403' | 'guest-spoof-503' | 'bridge-502' = '403';
    const client: MockClient = {
      id: 'client-403',
      type: 'window',
      postMessage: vi.fn((_msg: unknown, transfer?: Transferable[]) => {
        const replyPort = transfer?.[0] as MessagePort | undefined;
        if (mode === '403') {
          replyPort?.postMessage({
            status: 403,
            statusText: 'Forbidden',
            headers: { 'content-type': 'text/plain', vary: 'Origin' },
            body: new TextEncoder().encode(blockedBody),
          });
        } else if (mode === 'guest-spoof-503') {
          replyPort?.postMessage({
            status: 503,
            statusText: 'Service Unavailable',
            headers: {
              'content-type': 'text/plain',
              [PREVIEW_TRANSPORT_ERROR_HEADER]: 'bridge',
            },
            body: new TextEncoder().encode('guest maintenance'),
          });
        } else {
          replyPort?.postMessage({
            status: 502,
            statusText: 'Bad Gateway',
            headers: { 'content-type': 'text/plain' },
            body: new TextEncoder().encode('bridge timeout'),
            transportError: 'bridge',
          });
        }
      }),
    };
    const scope = makeMockScope([client]);
    const interceptor = createPreviewInterceptor(scope as unknown as ServiceWorkerGlobalScope, {
      timeoutMs: 3_000,
      transportErrorToken: token,
    });
    scope.postMessage(
      {
        type: SW_PREVIEW_READY,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
        ports: [5174],
      },
      client,
    );

    const response = await scope.fetch('http://x/preview/5174/', { clientId: 'client-403' });
    expect(response.status).toBe(403);
    expect(response.statusText).toBe('Forbidden');
    expect(response.headers.get('content-type')).toBe('text/plain');
    expect(response.headers.get('vary')).toBe('Origin');
    expect(response.headers.get('Cross-Origin-Embedder-Policy')).toBe('credentialless');
    expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin');
    expect(response.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER)).toBeNull();
    expect(isPreviewUpstreamResponse(response, token)).toBe(true);
    expect(await response.text()).toBe(blockedBody);

    mode = 'guest-spoof-503';
    const spoofed = await scope.fetch('http://x/preview/5174/', { clientId: 'client-403' });
    expect(spoofed.status).toBe(503);
    expect(spoofed.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER)).toBe('bridge');
    expect(spoofed.headers.get('server-timing')).toBeNull();
    expect(isPreviewUpstreamResponse(spoofed, token)).toBe(true);
    expect(await spoofed.text()).toBe('guest maintenance');

    mode = 'bridge-502';
    const bridgeErr = await scope.fetch('http://x/preview/5174/', { clientId: 'client-403' });
    expect(bridgeErr.status).toBe(502);
    expect(bridgeErr.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER)).toBe(token);
    expect(bridgeErr.headers.get('server-timing')).toBe(PREVIEW_TRANSPORT_ERROR_TIMING);
    expect(isPreviewUpstreamResponse(bridgeErr, token)).toBe(false);
    interceptor.teardown();
  });
});
