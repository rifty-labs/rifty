import { PREVIEW_TRANSPORT_ERROR_HEADER } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import {
  SW_FRAME_VERSION,
  SW_PING,
  SW_PONG,
  SW_ROUTING_VERSION,
  getSwTransportErrorToken,
  recordSwTransportErrorToken,
} from '../src/protocol.ts';
import {
  type SwTokenContainer,
  type SwTokenController,
  verifyPreviewUpstreamResponse,
} from '../src/transport-provenance.ts';

class FakeController implements SwTokenController {
  pings = 0;
  responder: ((replyPort: MessagePort) => void) | null = null;

  postMessage(message: unknown, transfer: Transferable[]): void {
    const data = message as { type?: string };
    if (data?.type !== SW_PING) return;
    this.pings += 1;
    const replyPort = transfer[0];
    if (replyPort instanceof MessagePort) this.responder?.(replyPort);
  }
}

function makePong(token?: string, overrides: Record<string, unknown> = {}) {
  return {
    type: SW_PONG,
    from: 'service-worker',
    frameVersion: SW_FRAME_VERSION,
    routingVersion: SW_ROUTING_VERSION,
    ...(token === undefined ? {} : { transportErrorToken: token }),
    ...overrides,
  };
}

describe('[fault: provenance-lie] verifyPreviewUpstreamResponse SW token refresh', () => {
  it('takes zero pings on happy-path 200/403, unmarked guest 503, matching SW 503, and status 0/NaN', async () => {
    const controller = new FakeController();
    const container: SwTokenContainer = { controller };
    recordSwTransportErrorToken(controller, 'token-1');

    expect(
      await verifyPreviewUpstreamResponse(new Response('ok', { status: 200 }), { container }),
    ).toBe(true);
    expect(
      await verifyPreviewUpstreamResponse(new Response('blocked', { status: 403 }), { container }),
    ).toBe(true);
    expect(
      await verifyPreviewUpstreamResponse(new Response('guest 503', { status: 503 }), {
        container,
      }),
    ).toBe(true);
    expect(
      await verifyPreviewUpstreamResponse(
        new Response('sw 503', {
          status: 503,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'token-1' },
        }),
        { container },
      ),
    ).toBe(false);
    expect(await verifyPreviewUpstreamResponse(Response.error(), { container })).toBe(false);
    expect(
      await verifyPreviewUpstreamResponse(
        { status: Number.NaN, headers: new Headers() },
        { container },
      ),
    ).toBe(false);
    expect(controller.pings).toBe(0);
  });

  it('refreshes on SW idle-restart token rotation under the same controller and rejects synthetic 503', async () => {
    const controller = new FakeController();
    const container: SwTokenContainer = { controller };
    recordSwTransportErrorToken(controller, 'token-1');
    // SW thread was terminated while idle and re-evaluated with a new per-instance token.
    controller.responder = (port) => port.postMessage(makePong('token-2'));

    const restartedSw503 = new Response('No client to serve preview port 5173', {
      status: 503,
      headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'token-2' },
    });
    expect(await verifyPreviewUpstreamResponse(restartedSw503, { container })).toBe(false);
    expect(controller.pings).toBe(1);
    expect(getSwTransportErrorToken(controller)).toBe('token-2');

    // Subsequent synthetic 503 hits refreshed cache with zero extra pings.
    expect(await verifyPreviewUpstreamResponse(restartedSw503, { container })).toBe(false);
    expect(controller.pings).toBe(1);
  });

  it('accepts guest-spoofed x-rifty-preview-error on 503 after confirming current SW token via one ping', async () => {
    const controller = new FakeController();
    const container: SwTokenContainer = { controller };
    recordSwTransportErrorToken(controller, 'token-1');
    controller.responder = (port) => port.postMessage(makePong('token-1'));

    const guestSpoofed503 = new Response('guest maintenance', {
      status: 503,
      headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'bridge' },
    });
    expect(await verifyPreviewUpstreamResponse(guestSpoofed503, { container })).toBe(true);
    expect(controller.pings).toBe(1);
  });

  it('handles post-proof controllerchange: verifies new v8 controller and rejects stale v7 or unresponsive SW', async () => {
    const oldController = new FakeController();
    recordSwTransportErrorToken(oldController, 'token-old');
    const newController = new FakeController();
    newController.responder = (port) => port.postMessage(makePong('token-new'));
    const container = { controller: newController as SwTokenController | null };

    // New v8 controller synthetic 503 -> refreshed and rejected.
    expect(
      await verifyPreviewUpstreamResponse(
        new Response('sw 503', {
          status: 503,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'token-new' },
        }),
        { container },
      ),
    ).toBe(false);
    expect(newController.pings).toBe(1);
    expect(getSwTransportErrorToken(newController)).toBe('token-new');

    // Stale v7 replacement controller emitting unmarked 503 -> refresh rejects v7 PONG -> false.
    const staleV7 = new FakeController();
    staleV7.responder = (port) => port.postMessage(makePong(undefined, { routingVersion: '7' }));
    container.controller = staleV7;
    expect(
      await verifyPreviewUpstreamResponse(new Response('stale 503', { status: 503 }), {
        container,
        timeoutMs: 50,
      }),
    ).toBe(false);

    // Missing controller or unresponsive timeout -> false (uncertain never satisfies readiness).
    container.controller = null;
    expect(
      await verifyPreviewUpstreamResponse(new Response('503', { status: 503 }), { container }),
    ).toBe(false);

    const silent = new FakeController();
    container.controller = silent;
    expect(
      await verifyPreviewUpstreamResponse(new Response('503', { status: 503 }), {
        container,
        timeoutMs: 30,
      }),
    ).toBe(false);
  });
});
