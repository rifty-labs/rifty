import { NotImplementedError } from '@riftydev/io';
import {
  bridgeCrossRealmPreview,
  getPreviewTransportError,
  registerPreview,
} from '@riftydev/net/page';
import {
  SW_FRAME_VERSION,
  SW_PING,
  SW_ROUTING_VERSION,
  type SerializedRequest,
  type SerializedResponse,
  type ServiceWorkerRegistrationResult,
  ServiceWorkerRegistrationTimeoutError,
  type SyncFsBridge,
  awaitServiceWorkerActivation,
  awaitServiceWorkerReplacement,
  connectSyncFsBridge,
  registerServiceWorker,
  setupPreviewBridge,
} from '@riftydev/service-worker';

export interface SandboxServiceWorker {
  readonly active: boolean;
  readonly swError?: string;
  readonly registration?: ServiceWorkerRegistration;
  /** Why there is none: `register()` has not answered yet. */
  readonly silent?: string | undefined;
  /** `serviceWorkerScope` was given (#914): the page need not be controlled. */
  readonly hasOwnScope?: boolean;
  /** The worker's parts, read at a late answer: no child bridge reads them then. */
  readonly routesPreview?: boolean;
}

/**
 * Chromium gives a hard-reloaded page no controller beside its active service worker (ADR-0642).
 * Answers at once, without a promise, for a page that has one or can have none.
 */
export function isHardReloaded(options: { readonly skipServiceWorker?: boolean }):
  | false
  | Promise<boolean> {
  const container = globalThis.navigator?.serviceWorker;
  if (options.skipServiceWorker || container === undefined || container.controller !== null)
    return false;
  return container.getRegistration().then(
    (registration) => Boolean(registration?.active),
    () => false,
  );
}

/**
 * Never rejects: a failed registration leaves the sandbox without preview and child processes. One that did not
 * answer in time and does so later changes the object given here: it, not the sandbox, is what the wait holds.
 */
export async function bootServiceWorker(
  options: {
    readonly skipServiceWorker?: boolean;
    readonly serviceWorkerUrl?: string;
    readonly serviceWorkerScope?: string;
  },
  registerSw: ((url: string, scope?: string) => Promise<unknown>) | undefined,
  logger: Pick<Console, 'warn'>,
): Promise<SandboxServiceWorker> {
  if (options.skipServiceWorker) return { active: false };
  const url = options.serviceWorkerUrl ?? '/sw.js';
  const scope = options.serviceWorkerScope;
  const register =
    registerSw ??
    ((u: string, s?: string) => registerServiceWorker(u, s === undefined ? {} : { scope: s }));
  const taken = async (
    registration: ServiceWorkerRegistration,
    parts: Pick<SandboxServiceWorker, 'routesPreview'> = {},
  ): Promise<SandboxServiceWorker> => {
    // Active, and the page in its scope has no controller: nobody gives it one (ADR-0642).
    if (navigator.serviceWorker.controller === null && location.href.startsWith(registration.scope))
      await awaitServiceWorkerReplacement(navigator.serviceWorker, registration, window);
    return { active: true, registration, hasOwnScope: scope !== undefined, ...parts };
  };
  try {
    const result = (await (scope === undefined ? register(url) : register(url, scope))) as
      | ServiceWorkerRegistrationResult
      | undefined;
    return result?.registration === undefined ? { active: true } : await taken(result.registration);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const silent = err instanceof ServiceWorkerRegistrationTimeoutError;
    const swError = silent
      ? `${reason}: no preview and no child processes until it does; children then need a restart()`
      : reason;
    logger.warn(`[rifty] service worker registration failed: ${swError}`);
    if (!silent) return { active: false, swError };
    const state: SandboxServiceWorker = { active: false, swError, silent: reason };
    // Its own answer, waited for as any; never asked again: the page may have asked for another
    // script of the scope meanwhile (C30).
    err.late
      .then((registration) => awaitServiceWorkerActivation(registration))
      .then(async ({ registration }) => taken(registration, await partsOf(registration)))
      .then(
        (next) => {
          Object.assign(state, next, { silent: undefined });
          // Else silent for who waits for `ports`: the event does not come.
          if (state.routesPreview === false)
            logger.warn(
              '[rifty] the service worker that answered late does not route previews: this sandbox has no preview; a restart() reads the service worker again',
            );
        },
        () => {},
      );
    return state;
  }
}

/** The worker's parts, as its child-process handshake states them; none read: as an SW from before parts. */
async function partsOf(
  registration: ServiceWorkerRegistration,
): Promise<Pick<SandboxServiceWorker, 'routesPreview'>> {
  try {
    // The one the answer brought, though it may not be active yet: a message to the outgoing one
    // makes Chromium hold the takeover up to 30 s.
    const worker = registration.installing ?? registration.waiting ?? registration.active;
    const brought = { active: worker } as ServiceWorkerRegistration;
    const bridge = await connectSyncFsBridge(() => {}, navigator.serviceWorker, brought);
    bridge.dispose();
    return { routesPreview: bridge.routesPreview };
  } catch {
    return {};
  }
}

/** Default: the page's controller. Narrow scope: a SW intercepts only Workers whose URL is inside it. */
export async function connectChildBridge(
  onRequest: Parameters<typeof connectSyncFsBridge>[0],
  sw: SandboxServiceWorker,
  workerUrl: string,
): Promise<SyncFsBridge> {
  const { registration } = sw;
  if (!sw.hasOwnScope || registration === undefined) return connectSyncFsBridge(onRequest);
  const child = new URL(workerUrl, document.baseURI).href;
  if (!child.startsWith(registration.scope))
    throw new Error(
      `child Worker URL ${child} is outside the rifty Service Worker scope ${registration.scope}`,
    );
  return connectSyncFsBridge(onRequest, navigator.serviceWorker, registration);
}

/** SDK preview routes: `/preview/<port>/`. */
export const PREVIEW_BASE = '/preview/';

/**
 * Preview needs the page controlled (READY goes to its controller) and its iframe navigation,
 * matched by its own URL, intercepted: both inside the scope. `routesPreview` false: the SW's
 * handshake answer lists its parts without `'preview'` (ADR-0622 2026-12-26).
 */
export function previewRefusal(
  sw: SandboxServiceWorker,
  routesPreview = sw.routesPreview ?? true,
): NotImplementedError | null {
  if (!routesPreview)
    return new NotImplementedError(
      'sandbox.toolchain.startBin',
      "the service worker's preview routing is not in this sandbox: add the 'net' capability",
    );
  const { registration } = sw;
  if (!sw.hasOwnScope || registration === undefined) return null;
  const outside = [location.href, new URL(PREVIEW_BASE, location.href).href].find(
    (url) => !url.startsWith(registration.scope),
  );
  if (outside === undefined) return null;
  return new NotImplementedError(
    'sandbox.preview.service-worker-scope',
    `${outside} is outside the rifty Service Worker scope ${registration.scope}`,
  );
}

/**
 * The capability row preview backs (`toolchain.dev-hmr`): throws where {@link previewRefusal} does;
 * on a page the registered service worker does not control the dev server runs and its preview does
 * not load. Without a registration of ours (`skipServiceWorker`, `swError`) any controller counts.
 */
export function previewCapability<T extends { readonly feature: string }>(
  sw: SandboxServiceWorker,
  row: T,
  routesPreview = sw.routesPreview ?? true,
):
  | T
  | { readonly feature: string; readonly status: 'degraded'; readonly warning: string }
  | {
      readonly feature: string;
      readonly status: 'throwing';
      readonly error: { readonly name: 'NotImplementedError'; readonly feature: string };
    } {
  if (row.feature !== 'toolchain.dev-hmr') return row;
  const refusal = previewRefusal(sw, routesPreview);
  if (refusal === null) {
    const controller = globalThis.navigator?.serviceWorker?.controller;
    const ours = sw.registration === undefined || controller === sw.registration.active;
    if (controller && ours && sw.silent === undefined) return row;
    return {
      feature: row.feature,
      status: 'degraded',
      warning: `${sw.silent ?? 'the rifty service worker does not control this page'}: a dev server runs, its preview does not load`,
    };
  }
  return {
    feature: row.feature,
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: refusal.feature },
  };
}

/** A Service Worker replaced meanwhile answers nothing; the bridge names its port to the next one. */
const ROUTED_WAIT_MS = 5_000;

/**
 * Until the Service Worker has read what this page posted before: a request goes to it past the
 * page's messages, so a port just named may still be unknown there (503). No wait where none
 * controls the page. `stop` ends the wait.
 */
function messagesRead(): { readonly read: Promise<void>; stop(): void } {
  const controller = globalThis.navigator?.serviceWorker?.controller;
  if (!controller) return { read: Promise.resolve(), stop() {} };
  const { port1, port2 } = new MessageChannel();
  let stop = (): void => {};
  const read = new Promise<void>((resolve) => {
    stop = () => {
      clearTimeout(timer);
      port1.close();
      resolve();
    };
    const timer = setTimeout(stop, ROUTED_WAIT_MS);
    port1.onmessage = stop;
  });
  controller.postMessage(
    { type: SW_PING, frameVersion: SW_FRAME_VERSION, routingVersion: SW_ROUTING_VERSION },
    [port2],
  );
  return { read, stop };
}

export interface ToolchainPreview {
  /** Its URL works, or it is torn, or 5 s went. Rejects where its bridge's files did not come. */
  readonly routed: Promise<void>;
  tear(): void;
}

/**
 * Mount the no-COI toolchain preview bridge, preserving out-of-band transport-error provenance. Mounts of
 * one `project` share its cookies.
 */
export function mountToolchainPreview(
  port: number,
  ownerToken: string,
  project: object,
): ToolchainPreview {
  // Its Worker has no table of ports; the page may have one, of a Workbench.
  const bridge = bridgeCrossRealmPreview(port, { table: false, project });
  const unregister = registerPreview(port, bridge);
  const tearSw = setupPreviewBridge(
    async (request: SerializedRequest): Promise<SerializedResponse> => {
      const response = await bridge.dispatchStruct({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: request.body ?? null,
        browser: request.browser,
      });
      const transportError = getPreviewTransportError(response);
      return {
        status: response.status,
        statusText: response.statusText,
        headers: Object.fromEntries(response.headers),
        body: response.body,
        ...(transportError === undefined ? {} : { transportError }),
      };
    },
    { ownerToken, ports: [port] },
  );
  const { read, stop } = messagesRead();
  // Its files too: a fetch of the page's in its controller's stop for an update wakes it (#2065). One
  // that hangs is waited for as the Service Worker is; its first request waits on.
  const files = Promise.race([
    bridge.files,
    new Promise<void>((r) => setTimeout(r, ROUTED_WAIT_MS)),
  ]);
  return {
    routed: Promise.all([read, files]).then(() => {}),
    tear() {
      stop();
      try {
        tearSw();
      } finally {
        unregister();
        bridge.dispose();
      }
    },
  };
}
