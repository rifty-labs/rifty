import {
  DEFAULT_PREVIEW_PREFIX,
  PREVIEW_TRANSPORT_ERROR_HEADER,
  isPreviewUpstreamResponse,
} from '@riftydev/io';
import {
  SW_FRAME_VERSION,
  SW_PING,
  SW_PONG,
  SW_ROUTING_VERSION,
  getSwTransportErrorToken,
  recordSwTransportErrorToken,
} from './protocol.ts';

export interface SwTokenController {
  postMessage(message: unknown, transfer: Transferable[]): void;
}

export interface SwTokenContainer {
  readonly controller: SwTokenController | null;
}

export interface VerifyPreviewUpstreamOptions {
  /** Controlling SW container; when supplied, ambiguous 502/503 markers trigger one on-demand SW_PING refresh. */
  readonly container?: SwTokenContainer | null;
  /** Expected SW preview prefix when refreshing via SW_PING; omitted accepts any valid prefix. */
  readonly previewPrefix?: string;
  /** Bound for the on-demand SW_PING refresh (ms). Default 2_000. */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

const DEFAULT_REFRESH_TIMEOUT_MS = 2_000;

/**
 * Classify a preview probe response as real upstream vs rifty transport error,
 * refreshing the controlling SW's per-SW-instance nonce on demand when a
 * 502/503 carries an unrecognized `x-rifty-preview-error` marker (handles SW
 * idle-thread termination/restart under the same `controller` identity and
 * mid-session `controllerchange`) without extra pings on the happy path.
 * Any uncertain refresh outcome (missing/changed controller, stale SW, timeout,
 * abort) returns `false` so readiness never invents LIVE.
 */
export async function verifyPreviewUpstreamResponse(
  response: Pick<Response, 'status' | 'headers'>,
  options?: VerifyPreviewUpstreamOptions,
): Promise<boolean> {
  if (!(response.status >= 100)) return false;
  if (response.status !== 502 && response.status !== 503) return true;
  const marker = response.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER);
  if (options === undefined || options.container === undefined) {
    return isPreviewUpstreamResponse(response);
  }
  const container = options.container;
  if (container === null) return false;
  const controller = container.controller;
  if (controller === null) return false;

  const cached = getSwTransportErrorToken(controller);
  if (cached !== undefined && cached !== '') {
    if (marker === null || marker === '') return true;
    if (marker === cached) return false;
    // Non-empty marker !== cached token: either the SW thread restarted under
    // the same controller (new per-instance token) or a guest spoofed the header.
  }

  const freshToken = await refreshSwTransportErrorToken(container, controller, options);
  if (freshToken === null) return false;
  recordSwTransportErrorToken(controller, freshToken);
  return isPreviewUpstreamResponse(response, freshToken);
}

function refreshSwTransportErrorToken(
  container: SwTokenContainer,
  controller: SwTokenController,
  options: VerifyPreviewUpstreamOptions,
): Promise<string | null> {
  if (options.signal?.aborted) return Promise.resolve(null);
  const timeoutMs = options.timeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS;
  return new Promise<string | null>((resolve) => {
    let settled = false;
    let channel: MessageChannel;
    try {
      channel = new MessageChannel();
    } catch {
      resolve(null);
      return;
    }

    const finish = (token: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      channel.port1.removeEventListener('message', onMessage);
      channel.port1.close();
      resolve(token);
    };
    const onAbort = (): void => finish(null);
    const onMessage = (event: MessageEvent<unknown>): void => {
      let current: SwTokenController | null;
      try {
        current = container.controller;
      } catch {
        finish(null);
        return;
      }
      if (current !== controller) {
        finish(null);
        return;
      }
      finish(extractValidPongToken(event.data, options.previewPrefix));
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      channel.port1.addEventListener('message', onMessage);
      channel.port1.start();
      controller.postMessage(
        {
          type: SW_PING,
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
        },
        [channel.port2],
      );
    } catch {
      channel.port2.close();
      finish(null);
    }
  });
}

function extractValidPongToken(value: unknown, expectedPreviewPrefix?: string): string | null {
  if (value === null || typeof value !== 'object') return null;
  const frame = value as Readonly<Record<string, unknown>>;
  if (
    frame.type !== SW_PONG ||
    frame.from !== 'service-worker' ||
    frame.frameVersion !== SW_FRAME_VERSION ||
    frame.routingVersion !== SW_ROUTING_VERSION
  ) {
    return null;
  }
  if (expectedPreviewPrefix !== undefined) {
    const actualPrefix =
      frame.previewPrefix === undefined ? DEFAULT_PREVIEW_PREFIX : frame.previewPrefix;
    if (actualPrefix !== expectedPreviewPrefix) return null;
  }
  return typeof frame.transportErrorToken === 'string' && frame.transportErrorToken.length > 0
    ? frame.transportErrorToken
    : null;
}
