import { SW_CLAIM, SW_FRAME_VERSION, SW_ROUTING_VERSION } from './protocol.ts';

interface ReplaceableContainer {
  readonly controller: object | null;
  addEventListener(type: 'controllerchange', listener: EventListener): void;
  removeEventListener(type: 'controllerchange', listener: EventListener): void;
}

interface ReplacementTimers {
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(timerId: number): void;
}

const REPLACEMENT_TIMEOUT_MS = 5_000;

/**
 * Asked once per page: a silent server's unanswered check blocks the page's next `register()`.
 * An open that comes during the check waits for the same one.
 */
const checks = new WeakMap<object, Promise<unknown>>();

export interface ReplaceableServiceWorker extends EventTarget {
  postMessage(message: unknown, transfer: Transferable[]): void;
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
  container: ReplaceableContainer,
  registration: {
    readonly installing: ReplaceableServiceWorker | null;
    readonly waiting: ReplaceableServiceWorker | null;
    readonly active: ReplaceableServiceWorker | null;
    update(): Promise<unknown>;
  },
  timers: ReplacementTimers,
): Promise<void> {
  if (container.controller === null) {
    // First install: it claims the page when it activates.
    if (registration.active === null) {
      checks.set(registration, Promise.resolve());
      return;
    }
    registration.active.postMessage(
      { type: SW_CLAIM, frameVersion: SW_FRAME_VERSION, routingVersion: SW_ROUTING_VERSION },
      [],
    );
  }
  const checked = checks.get(registration) ?? registration.update().catch(() => {});
  checks.set(registration, checked);
  let timerId: number | undefined;
  const ended = new AbortController();
  let check = (): void => {};
  const onChange = (): void => check();
  const bound = new Promise<void>((resolve) => {
    timerId = timers.setTimeout(resolve, REPLACEMENT_TIMEOUT_MS);
  });
  const replaced = async (): Promise<void> => {
    await checked;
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
