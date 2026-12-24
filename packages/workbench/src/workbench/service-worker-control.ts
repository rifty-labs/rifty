import { DEFAULT_PREVIEW_PREFIX } from '@riftydev/io';
import {
  SW_CLAIM,
  SW_FRAME_VERSION,
  SW_PING,
  SW_PONG,
  SW_ROUTING_VERSION,
  getSwTransportErrorToken,
  recordSwTransportErrorToken,
  verifyPreviewUpstreamResponse,
} from '@riftydev/service-worker';

export interface ServiceWorkerControlWorker {
  postMessage(message: unknown, transfer: Transferable[]): void;
}

export interface ServiceWorkerControlContainer {
  readonly controller: ServiceWorkerControlWorker | null;
  addEventListener(type: 'controllerchange' | 'message', listener: EventListener): void;
  removeEventListener(type: 'controllerchange' | 'message', listener: EventListener): void;
}

export interface ServiceWorkerControlTimers {
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(timerId: number): void;
}

export class ServiceWorkerControlAbortedError extends Error {
  constructor(reason?: unknown) {
    super('Service-worker control proof was aborted');
    this.name = 'ServiceWorkerControlAbortedError';
    this.cause = reason;
  }
}

export interface ServiceWorkerControlProofOptions {
  readonly container: ServiceWorkerControlContainer;
  readonly timeoutMs: number;
  readonly previewPrefix?: string;
  readonly signal?: AbortSignal;
  readonly timers: ServiceWorkerControlTimers;
}

const REPLACEMENT_TIMEOUT_MS = 5_000;

/** Asked once per page: a silent server's unanswered check blocks the page's next `register()`. */
const checkedRegistrations = new WeakSet<object>();

export interface ReplaceableServiceWorker extends ServiceWorkerControlWorker, EventTarget {
  readonly state: string;
}

/**
 * Lets a deploy's service worker take the page over before any Worker is asked for. Chromium may
 * lose a module Worker's script request made meanwhile: no response, no error. Chromium's own check
 * for a deploy at the same URL runs after the page has loaded, so it is asked for here.
 * Offline, or with a replacement that requests still under way hold up, the open goes on under the
 * earlier one.
 *
 * A page without a controller beside an active service worker (hard reload; unregister then register
 * while another client lives) gets none by itself: that one claimed its pages when it activated. It
 * is asked to claim again.
 */
export async function awaitServiceWorkerReplacement(
  container: ServiceWorkerControlContainer,
  registration: {
    readonly installing: ReplaceableServiceWorker | null;
    readonly waiting: ReplaceableServiceWorker | null;
    readonly active: ReplaceableServiceWorker | null;
    update(): Promise<unknown>;
  },
  timers: ServiceWorkerControlTimers,
): Promise<void> {
  const isChecked = checkedRegistrations.has(registration);
  checkedRegistrations.add(registration);
  if (container.controller === null) {
    // First install: it claims the page when it activates.
    if (registration.active === null) return;
    registration.active.postMessage(
      { type: SW_CLAIM, frameVersion: SW_FRAME_VERSION, routingVersion: SW_ROUTING_VERSION },
      [],
    );
  }
  let timerId: number | undefined;
  const ended = new AbortController();
  let check = (): void => {};
  const onChange = (): void => check();
  const bound = new Promise<void>((resolve) => {
    timerId = timers.setTimeout(resolve, REPLACEMENT_TIMEOUT_MS);
  });
  const replaced = async (): Promise<void> => {
    if (!isChecked) await registration.update().catch(() => {});
    // `active` while it activates: it claims the page then.
    const next = registration.installing ?? registration.waiting ?? registration.active;
    if (next === null) return;
    await new Promise<void>((resolve) => {
      check = () => {
        // Chromium reports `activated` 1 s after the claim. That state counts for a page another
        // registration controls: this one never will.
        if (container.controller === next || ['activated', 'redundant'].includes(next.state))
          resolve();
      };
      next.addEventListener('statechange', onChange, { signal: ended.signal });
      check();
    });
  };
  container.addEventListener('controllerchange', onChange);
  await Promise.race([replaced(), bound]);
  container.removeEventListener('controllerchange', onChange);
  ended.abort();
  if (timerId !== undefined) timers.clearTimeout(timerId);
}

export function proveRiftyServiceWorkerControl(
  options: ServiceWorkerControlProofOptions,
): Promise<void> {
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    return Promise.reject(
      new RangeError('Service-worker control proof timeout must be a positive finite number'),
    );
  }
  if (options.signal?.aborted) {
    return Promise.reject(new ServiceWorkerControlAbortedError(options.signal.reason));
  }
  const previewPrefix = options.previewPrefix ?? DEFAULT_PREVIEW_PREFIX;
  return new Promise((resolve, reject) => {
    let settled = false;
    let activeAttempt:
      | {
          readonly controller: ServiceWorkerControlWorker;
          readonly port: MessagePort;
          readonly onMessage: (event: MessageEvent<unknown>) => void;
        }
      | undefined;
    let timerId: number | undefined;
    let controllerListenerAttached = false;
    let abortListenerAttached = false;

    const closeActiveAttempt = (): void => {
      if (activeAttempt === undefined) return;
      const attempt = activeAttempt;
      activeAttempt = undefined;
      attempt.port.removeEventListener('message', attempt.onMessage);
      attempt.port.close();
    };

    const cleanup = (): void => {
      if (timerId !== undefined) options.timers.clearTimeout(timerId);
      if (controllerListenerAttached) {
        options.container.removeEventListener('controllerchange', onControllerChange);
      }
      if (abortListenerAttached) options.signal?.removeEventListener('abort', onAbort);
      closeActiveAttempt();
    };

    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error === undefined) resolve();
      else reject(error);
    };

    const onControllerChange: EventListener = (): void => {
      if (settled) return;
      let controller: ServiceWorkerControlWorker | null;
      try {
        controller = options.container.controller;
      } catch (error) {
        finish(toError(error));
        return;
      }
      closeActiveAttempt();
      if (controller === null) return;
      let channel: MessageChannel;
      try {
        channel = new MessageChannel();
      } catch (error) {
        finish(toError(error));
        return;
      }
      const onMessage = (event: MessageEvent<unknown>): void => {
        if (activeAttempt?.port !== channel.port1) return;
        let currentController: ServiceWorkerControlWorker | null;
        try {
          currentController = options.container.controller;
        } catch (error) {
          finish(toError(error));
          return;
        }
        const transportErrorToken = matchPongToken(event.data, previewPrefix);
        if (currentController !== controller || transportErrorToken === null) return;
        recordSwTransportErrorToken(controller, transportErrorToken, previewPrefix);
        finish();
      };
      activeAttempt = { controller, port: channel.port1, onMessage };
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
      } catch (error) {
        channel.port2.close();
        finish(toError(error));
      }
    };

    const onAbort: EventListener = (): void =>
      finish(new ServiceWorkerControlAbortedError(options.signal?.reason));

    try {
      timerId = options.timers.setTimeout(() => {
        const awaited = activeAttempt === undefined ? 'a controller' : 'PONG';
        finish(new Error(`Service-worker control proof timed out waiting for ${awaited}`));
      }, options.timeoutMs);
      options.container.addEventListener('controllerchange', onControllerChange);
      controllerListenerAttached = true;
      options.signal?.addEventListener('abort', onAbort, { once: true });
      abortListenerAttached = options.signal !== undefined;
    } catch (error) {
      finish(toError(error));
      return;
    }

    if (options.signal?.aborted) onAbort(new Event('abort'));
    else onControllerChange(new Event('controllerchange'));
  });
}

function matchPongToken(value: unknown, previewPrefix: string): string | null {
  if (value === null || typeof value !== 'object') return null;
  const frame = value as Readonly<Record<string, unknown>>;
  if (
    frame.type !== SW_PONG ||
    frame.from !== 'service-worker' ||
    frame.frameVersion !== SW_FRAME_VERSION ||
    frame.routingVersion !== SW_ROUTING_VERSION ||
    (frame.previewPrefix === undefined ? DEFAULT_PREVIEW_PREFIX : frame.previewPrefix) !==
      previewPrefix
  ) {
    return null;
  }
  return typeof frame.transportErrorToken === 'string' && frame.transportErrorToken.length > 0
    ? frame.transportErrorToken
    : null;
}

export async function probeControlledPreview(
  deps: {
    readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
    readonly serviceWorker: ServiceWorkerControlContainer;
  },
  previewPrefix: string | undefined,
  url: string,
  signal: AbortSignal,
): Promise<{ readonly ok: boolean; readonly status: number }> {
  const controllerBefore = deps.serviceWorker.controller;
  const cachedTokenBefore = getSwTransportErrorToken(controllerBefore);
  const res = await deps.fetch(url, { cache: 'no-store', signal });
  await res.body?.cancel().catch(() => {});
  const ok = await verifyPreviewUpstreamResponse(res, {
    container: deps.serviceWorker,
    controllerBefore,
    cachedTokenBefore,
    previewPrefix: previewPrefix ?? DEFAULT_PREVIEW_PREFIX,
    signal,
  });
  return { ok, status: res.status };
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
