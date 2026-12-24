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

  it('rejects controller replacement mid-fetch (controllerBefore !== controller) without accepting controller A 503', async () => {
    const controllerA = new FakeController();
    const controllerB = new FakeController();
    recordSwTransportErrorToken(controllerA, 'token-a');
    recordSwTransportErrorToken(controllerB, 'token-b');
    const container: SwTokenContainer = { controller: controllerB };

    const synthetic503FromA = new Response('No client to serve preview port 5173', {
      status: 503,
      headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'token-a' },
    });
    expect(
      await verifyPreviewUpstreamResponse(synthetic503FromA, {
        container,
        controllerBefore: controllerA,
      }),
    ).toBe(false);
    expect(controllerB.pings).toBe(0);
  });

  it('rejects double SW rotation mid-probe (token A -> B on response -> C on ping) and refreshes cache to C', async () => {
    const controller = new FakeController();
    const container: SwTokenContainer = { controller };
    recordSwTransportErrorToken(controller, 'token-a');
    // SW rotated A -> B (stamped on this 503) and rotated again B -> C before SW_PING lands.
    controller.responder = (port) => port.postMessage(makePong('token-c'));

    const intermediate503 = new Response('No client to serve preview port 5173', {
      status: 503,
      headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'token-b' },
    });
    expect(
      await verifyPreviewUpstreamResponse(intermediate503, {
        container,
        controllerBefore: controller,
      }),
    ).toBe(false);
    expect(controller.pings).toBe(1);
    expect(getSwTransportErrorToken(controller)).toBe('token-c');
  });

  it('rejects aborted 403/503 and requires controller proof + matching prefix even on 200/403', async () => {
    const controller = new FakeController();
    const container: SwTokenContainer = { controller };
    recordSwTransportErrorToken(controller, 'token-1', '/preview/');

    // Aborted signal fails BEFORE fast paths (zero pings).
    const aborted = new AbortController();
    aborted.abort();
    expect(
      await verifyPreviewUpstreamResponse(new Response('blocked', { status: 403 }), {
        container,
        controllerBefore: controller,
        signal: aborted.signal,
      }),
    ).toBe(false);
    expect(
      await verifyPreviewUpstreamResponse(new Response('guest 503', { status: 503 }), {
        container,
        controllerBefore: controller,
        signal: aborted.signal,
      }),
    ).toBe(false);
    expect(controller.pings).toBe(0);

    // Unverified controller on 200/403 triggers SW_PING; stale/wrong-prefix SW rejects!
    const wrongPrefix = new FakeController();
    wrongPrefix.responder = (port) =>
      port.postMessage(makePong('token-other', { previewPrefix: '/other/' }));
    expect(
      await verifyPreviewUpstreamResponse(new Response('ok', { status: 200 }), {
        container: { controller: wrongPrefix },
        controllerBefore: wrongPrefix,
        previewPrefix: '/preview/',
      }),
    ).toBe(false);
    expect(wrongPrefix.pings).toBe(1);

    // Valid v8 controller matching prefix proves on demand and accepts 403 (0 extra pings afterwards).
    const freshV8 = new FakeController();
    freshV8.responder = (port) =>
      port.postMessage(makePong('token-v8', { previewPrefix: '/preview/' }));
    expect(
      await verifyPreviewUpstreamResponse(new Response('blocked', { status: 403 }), {
        container: { controller: freshV8 },
        controllerBefore: freshV8,
        previewPrefix: '/preview/',
      }),
    ).toBe(true);
    expect(freshV8.pings).toBe(1);
    expect(
      await verifyPreviewUpstreamResponse(new Response('blocked', { status: 403 }), {
        container: { controller: freshV8 },
        controllerBefore: freshV8,
        previewPrefix: '/preview/',
      }),
    ).toBe(true);
    expect(freshV8.pings).toBe(1);
  });

  it('rejects marked 503 on unproven controller (cached===undefined, marker B, PONG C) and caches C for next probe', async () => {
    const controller = new FakeController();
    const container: SwTokenContainer = { controller };
    // Controller was unproven before fetch; SW rotated from B (response marker) -> C (PONG).
    controller.responder = (port) =>
      port.postMessage(makePong('token-c', { previewPrefix: '/preview/' }));

    const marked503FromB = new Response('No client to serve preview port 5173', {
      status: 503,
      headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'token-b' },
    });
    expect(
      await verifyPreviewUpstreamResponse(marked503FromB, {
        container,
        controllerBefore: controller,
        cachedTokenBefore: undefined,
        previewPrefix: '/preview/',
      }),
    ).toBe(false);
    expect(controller.pings).toBe(1);
    expect(getSwTransportErrorToken(controller)).toBe('token-c');

    // Genuine guest-spoofed 503 succeeds cleanly on the very next probe against the cached token C.
    const guestSpoofed503 = new Response('guest maintenance', {
      status: 503,
      headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'bridge' },
    });
    expect(
      await verifyPreviewUpstreamResponse(guestSpoofed503, {
        container,
        controllerBefore: controller,
        cachedTokenBefore: 'token-c',
        previewPrefix: '/preview/',
      }),
    ).toBe(true);
    expect(controller.pings).toBe(2);
  });

  it('rejects marked 503 when a concurrent probe rotated cache to C before response B is classified', async () => {
    const controller = new FakeController();
    const container: SwTokenContainer = { controller };
    // Probe 1 saw token-a before fetch; concurrent Probe 2 already rotated cache to token-c.
    recordSwTransportErrorToken(controller, 'token-c', '/preview/');

    const marked503FromB = new Response('No client to serve preview port 5173', {
      status: 503,
      headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'token-b' },
    });
    expect(
      await verifyPreviewUpstreamResponse(marked503FromB, {
        container,
        controllerBefore: controller,
        cachedTokenBefore: 'token-a',
        previewPrefix: '/preview/',
      }),
    ).toBe(false);
    expect(controller.pings).toBe(0);
  });
});
