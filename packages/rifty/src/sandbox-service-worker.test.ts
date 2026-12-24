import { PREVIEW_TRANSPORT_ERROR_HEADER } from '@riftydev/io';
import { dispatchToPort, serveCrossRealmPreview } from '@riftydev/net';
import {
  SW_FRAME_VERSION,
  SW_PREVIEW_REQUEST,
  SW_ROUTING_VERSION,
  type SerializedResponse,
} from '@riftydev/service-worker';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountToolchainPreview } from './sandbox-service-worker.ts';

describe('[fault: false-fallback] mountToolchainPreview out-of-band transportError provenance', () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.restoreAllMocks();
  });

  it('forwards out-of-band transportError on synthetic 502s and leaves real upstream 403/503 untouched', async () => {
    const swListeners = new Set<(event: MessageEvent) => void>();
    const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          controller: { postMessage: vi.fn() },
          addEventListener(type: string, fn: (event: MessageEvent) => void) {
            if (type === 'message') swListeners.add(fn);
          },
          removeEventListener(type: string, fn: (event: MessageEvent) => void) {
            if (type === 'message') swListeners.delete(fn);
          },
        },
      },
    });
    cleanups.push(() => {
      if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore);
      else Reflect.deleteProperty(globalThis, 'navigator');
    });

    const port = 5289;
    let mode: '403' | 'no-listener' | 'spoof-503' = '403';
    cleanups.push(
      serveCrossRealmPreview(port, async (req) => {
        if (mode === 'no-listener') return dispatchToPort(59999, req);
        if (mode === 'spoof-503') {
          return new Response('guest maintenance', {
            status: 503,
            headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'bridge' },
          });
        }
        return new Response('Blocked request.', {
          status: 403,
          statusText: 'Forbidden',
          headers: { 'content-type': 'text/plain' },
        });
      }),
    );

    const tearDown = mountToolchainPreview(port, 'owner-toolchain');
    cleanups.push(tearDown);

    const sendSwRequest = async (): Promise<SerializedResponse> => {
      const channel = new MessageChannel();
      const reply = new Promise<SerializedResponse>((resolve) => {
        channel.port1.onmessage = (e) => {
          channel.port1.close();
          resolve(e.data as SerializedResponse);
        };
      });
      const event = {
        data: {
          type: SW_PREVIEW_REQUEST,
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
          requestId: 'req-1',
          request: {
            port,
            url: `http://localhost:${String(port)}/`,
            method: 'GET',
            headers: {},
            body: null,
          },
        },
        ports: [channel.port2],
      } as unknown as MessageEvent;
      for (const listener of [...swListeners]) listener(event);
      return reply;
    };

    const blocked403 = await sendSwRequest();
    expect(blocked403.status).toBe(403);
    expect(blocked403.transportError).toBeUndefined();
    expect(blocked403.headers[PREVIEW_TRANSPORT_ERROR_HEADER]).toBeUndefined();

    mode = 'spoof-503';
    const spoofed503 = await sendSwRequest();
    expect(spoofed503.status).toBe(503);
    expect(spoofed503.transportError).toBeUndefined();
    expect(spoofed503.headers[PREVIEW_TRANSPORT_ERROR_HEADER]).toBe('bridge');

    mode = 'no-listener';
    const noListener502 = await sendSwRequest();
    expect(noListener502.status).toBe(502);
    expect(noListener502.transportError).toBe('no-listener');
    expect(noListener502.headers[PREVIEW_TRANSPORT_ERROR_HEADER]).toBeUndefined();
  });
});
