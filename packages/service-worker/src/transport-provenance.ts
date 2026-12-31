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
  getSwTransportErrorRecord,
  recordSwTransportErrorToken,
} from './protocol.ts';

export interface SwTokenController {
  postMessage(message: unknown, transfer: Transferable[]): void;
}

export interface SwTokenContainer {
  readonly controller: SwTokenController | null;
}

export interface VerifyPreviewUpstreamOptions {
  /** Controlling SW container; when supplied, verifies controller identity/provenance and refreshes on ambiguous 502/503 markers. */
  readonly container?: SwTokenContainer | null;
  /** Controller observed BEFORE `fetch()` started; if `container.controller` changed mid-fetch, rejects (`false`) so the caller re-probes. */
  readonly controllerBefore?: SwTokenController | null;
  /** Cached per-SW-instance token observed BEFORE `fetch()` started; guards against unproven-controller and concurrent-probe rotation races. */
  readonly cachedTokenBefore?: string;
  /** Expected SW preview prefix when verifying/refreshing via SW_PING; omitted accepts any valid prefix. */
  readonly previewPrefix?: string;
  /** Bound for the on-demand SW_PING refresh (ms). Default 2_000. */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

const DEFAULT_REFRESH_TIMEOUT_MS = 2_000;

/**
 * Who answered a preview probe: the guest `program`, rifty's `transport`, or `unsettled` — the
 * controller or its per-SW-instance nonce changed around this answer (SW idle-thread restart,
 * double rotation, concurrent-probe cache update, `controllerchange`, unanswered or aborted
 * `SW_PING`) and only a fresh probe can tell. Proven happy path: zero extra pings. Never invents
 * `program` for an uncertain answer. Workbench readiness's own reading; not for embedders.
 */
export async function classifyPreviewResponse(
  response: Pick<Response, 'status' | 'headers'>,
  options?: VerifyPreviewUpstreamOptions,
): Promise<'program' | 'transport' | 'unsettled'> {
  if (options?.signal?.aborted) return 'unsettled';
  if (!(response.status >= 100)) return 'transport';
  if (options === undefined || options.container === undefined) {
    return isPreviewUpstreamResponse(response) ? 'program' : 'transport';
  }
  const container = options.container;
  if (container === null) return 'transport';
  const controller = container.controller;
  if (options.controllerBefore !== undefined && controller !== options.controllerBefore) {
    return 'unsettled';
  }
  if (controller === null) return 'transport';

  const cached = getSwTransportErrorRecord(controller);
  const cachedToken = cached?.token;
  const hasCachedTokenBefore = 'cachedTokenBefore' in options;
  const tokenBefore = hasCachedTokenBefore ? options.cachedTokenBefore : cachedToken;
  const prefixMatches =
    options.previewPrefix === undefined || cached?.previewPrefix === options.previewPrefix;
  const proven = cachedToken !== undefined && cachedToken !== '' && prefixMatches;

  const isTransportStatus = response.status === 502 || response.status === 503;
  const marker = isTransportStatus ? response.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER) : null;
  const hasMarker = marker !== null && marker !== '';

  if (!proven) {
    const refreshed = await refreshSwTransportErrorToken(container, controller, options);
    if (refreshed === null) return 'unsettled';
    recordSwTransportErrorToken(controller, refreshed.token, refreshed.previewPrefix);
    if (!isTransportStatus || !hasMarker) return 'program';
    // Controller was unproven before fetch (missing cache or prefix mismatch): a marked
    // 502/503 may belong to an earlier SW instance before this refresh -> re-probe against
    // the freshly cached token so a genuine guest-spoofed 503 succeeds on the next probe.
    return 'unsettled';
  }

  if (!isTransportStatus || !hasMarker) return 'program';

  // A concurrent probe proved or rotated the cache while this fetch was in flight ->
  // re-probe cleanly instead of comparing a possibly-stale marked 502/503 against the new cache.
  if (hasCachedTokenBefore && (tokenBefore === undefined || cachedToken !== tokenBefore)) {
    return 'unsettled';
  }

  if (marker === cachedToken) return 'transport';

  // Non-empty marker !== cached token: either the SW thread restarted under the
  // same controller (possibly rotating more than once) or a guest spoofed the header.
  const refreshed = await refreshSwTransportErrorToken(container, controller, options);
  if (refreshed === null) return 'unsettled';
  recordSwTransportErrorToken(controller, refreshed.token, refreshed.previewPrefix);
  // If an SW instance rotation actually occurred, never classify this ambiguous
  // 502/503 as upstream (guards against double rotation A -> B(response) -> C(ping));
  // re-probe against the freshly cached token.
  if (refreshed.token !== cachedToken) return 'unsettled';
  return isPreviewUpstreamResponse(response, refreshed.token) ? 'program' : 'transport';
}

/** {@link classifyPreviewResponse} is `program`: any other outcome is `false`, so a caller re-probes or gives up. */
export async function verifyPreviewUpstreamResponse(
  response: Pick<Response, 'status' | 'headers'>,
  options?: VerifyPreviewUpstreamOptions,
): Promise<boolean> {
  return (await classifyPreviewResponse(response, options)) === 'program';
}

interface RefreshedSwToken {
  readonly token: string;
  readonly previewPrefix: string;
}

function refreshSwTransportErrorToken(
  container: SwTokenContainer,
  controller: SwTokenController,
  options: VerifyPreviewUpstreamOptions,
): Promise<RefreshedSwToken | null> {
  if (options.signal?.aborted) return Promise.resolve(null);
  const timeoutMs = options.timeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS;
  return new Promise<RefreshedSwToken | null>((resolve) => {
    let settled = false;
    let channel: MessageChannel;
    try {
      channel = new MessageChannel();
    } catch {
      resolve(null);
      return;
    }

    const finish = (result: RefreshedSwToken | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      channel.port1.removeEventListener('message', onMessage);
      channel.port1.close();
      resolve(result);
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
      finish(extractValidPong(event.data, options.previewPrefix));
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

function extractValidPong(value: unknown, expectedPreviewPrefix?: string): RefreshedSwToken | null {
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
  const actualPrefix =
    frame.previewPrefix === undefined ? DEFAULT_PREVIEW_PREFIX : frame.previewPrefix;
  if (typeof actualPrefix !== 'string') return null;
  if (expectedPreviewPrefix !== undefined && actualPrefix !== expectedPreviewPrefix) {
    return null;
  }
  if (typeof frame.transportErrorToken !== 'string' || frame.transportErrorToken.length === 0) {
    return null;
  }
  return { token: frame.transportErrorToken, previewPrefix: actualPrefix };
}
