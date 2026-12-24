import { NotImplementedError } from '@riftydev/io';
import {
  bridgeCrossRealmPreview,
  getPreviewTransportError,
  registerPort,
  unregisterPort,
} from '@riftydev/net';
import {
  type SerializedRequest,
  type SerializedResponse,
  type ServiceWorkerRegistrationResult,
  type SyncFsBridge,
  connectSyncFsBridge,
  registerServiceWorker,
  setupPreviewBridge,
} from '@riftydev/service-worker';

export interface SandboxServiceWorker {
  readonly active: boolean;
  readonly swError?: string;
  /** Set only with `serviceWorkerScope` (#914): the page need not be controlled. */
  readonly registration?: ServiceWorkerRegistration;
}

/** Never rejects: a failed registration leaves the sandbox without preview and child processes. */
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
  try {
    if (scope === undefined) {
      await (registerSw ?? registerServiceWorker)(url);
      return { active: true };
    }
    const result = (await (registerSw ?? ((u, s) => registerServiceWorker(u, { scope: s })))(
      url,
      scope,
    )) as ServiceWorkerRegistrationResult;
    return { active: true, registration: result.registration };
  } catch (err) {
    const swError = err instanceof Error ? err.message : String(err);
    logger.warn(`[rifty] service worker registration failed: ${swError}`);
    return { active: false, swError };
  }
}

/** Default: the page's controller. Narrow scope: a SW intercepts only Workers whose URL is inside it. */
export async function connectChildBridge(
  onRequest: Parameters<typeof connectSyncFsBridge>[0],
  sw: SandboxServiceWorker,
  workerUrl: string,
): Promise<SyncFsBridge> {
  const { registration } = sw;
  if (registration === undefined) return connectSyncFsBridge(onRequest);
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
 * matched by its own URL, intercepted: both inside the scope.
 */
export function previewRefusal(sw: SandboxServiceWorker): NotImplementedError | null {
  const { registration } = sw;
  if (registration === undefined) return null;
  const outside = [location.href, new URL(PREVIEW_BASE, location.href).href].find(
    (url) => !url.startsWith(registration.scope),
  );
  if (outside === undefined) return null;
  return new NotImplementedError(
    'sandbox.preview.service-worker-scope',
    `${outside} is outside the rifty Service Worker scope ${registration.scope}`,
  );
}

/** The capability row preview backs (`toolchain.dev-hmr`) throws where {@link previewRefusal} does. */
export function previewCapability<T extends { readonly feature: string }>(
  sw: SandboxServiceWorker,
  row: T,
):
  | T
  | {
      readonly feature: string;
      readonly status: 'throwing';
      readonly error: { readonly name: 'NotImplementedError'; readonly feature: string };
    } {
  const refusal = row.feature === 'toolchain.dev-hmr' ? previewRefusal(sw) : null;
  if (refusal === null) return row;
  return {
    feature: row.feature,
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: refusal.feature },
  };
}

/** Mount the no-COI toolchain preview bridge, preserving out-of-band transport-error provenance. */
export function mountToolchainPreview(port: number, ownerToken: string): () => void {
  const bridge = bridgeCrossRealmPreview(port);
  registerPort(port, bridge);
  const tearSw = setupPreviewBridge(
    async (request: SerializedRequest): Promise<SerializedResponse> => {
      const response = await bridge.dispatchStruct({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: request.body ?? null,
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
  return (): void => {
    tearSw();
    unregisterPort(port);
    bridge.dispose();
  };
}
