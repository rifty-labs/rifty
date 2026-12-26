/** ADR-0539: stateless SW routing, one reply port per owner request. */
const OPEN = 'rifty-sync-fs-open/v1';
const REQUEST = 'rifty-sync-fs-request/v1';
const PATH = '__rifty_sync_fs/';
/** The SW answers 504 when the owner has not replied by then (its page or itself blocked). */
export const SYNC_FS_TIMEOUT_MS = 30_000;
/**
 * On every answer of this route: the child tells the SW from a host server or proxy by it.
 * `answers=marked` on the endpoint says so; an older SW, still active after an upgrade, omits both.
 */
const ANSWERED_BY = { 'Rifty-Sync-Fs': 'v1' };

/** A rifty SW composition's parts beside its lifecycle, as its handshake answer states them. */
export type ServiceWorkerPart = 'sync-fs' | 'preview';

export interface SyncFsBridge {
  readonly endpoint: string;
  /** False when the SW states its parts without preview routing; an SW from before parts omits them. */
  readonly routesPreview: boolean;
  dispose(): void;
}

/**
 * Without `registration` the peer is the page's controller. With it (#914: page
 * outside the scope) the peer is `registration.active`, read live so an SW update is followed.
 */
export async function connectSyncFsBridge(
  onRequest: (bytes: Uint8Array, reply: MessagePort, caller: string) => void,
  container: ServiceWorkerContainer = navigator.serviceWorker,
  registration?: ServiceWorkerRegistration,
): Promise<SyncFsBridge> {
  const peer = (): ServiceWorker | null =>
    registration === undefined ? container.controller : registration.active;
  if (registration !== undefined && registration.active === null)
    throw new Error('rifty Service Worker is not active');
  const controller =
    peer() ??
    (await new Promise<ServiceWorker>((resolve, reject) => {
      const changed = (): void => {
        if (container.controller === null) return;
        clearTimeout(timer);
        container.removeEventListener('controllerchange', changed);
        resolve(container.controller);
      };
      const timer = setTimeout(() => {
        container.removeEventListener('controllerchange', changed);
        reject(new Error('no controlling rifty Service Worker'));
      }, 3000);
      container.addEventListener('controllerchange', changed);
      changed();
    }));
  const token = crypto.randomUUID();
  const channel = new MessageChannel();
  const { endpoint, routesPreview } = await new Promise<Omit<SyncFsBridge, 'dispose'>>(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        channel.port1.close();
        reject(new Error('rifty Service Worker child-process handshake timed out'));
      }, 3000);
      channel.port1.onmessage = (event: MessageEvent<{ endpoint?: unknown; parts?: unknown }>) => {
        clearTimeout(timer);
        channel.port1.close();
        const { endpoint, parts } = event.data ?? {};
        if (
          typeof endpoint !== 'string' ||
          (parts !== undefined &&
            !(Array.isArray(parts) && parts.every((part) => typeof part === 'string')))
        )
          reject(new Error('invalid child-process handshake'));
        else resolve({ endpoint, routesPreview: parts === undefined || parts.includes('preview') });
      };
      controller.postMessage({ type: OPEN, token }, [channel.port2]);
    },
  );
  const listener = (event: MessageEvent): void => {
    if (event.source !== peer() || event.data?.type !== REQUEST || event.data.token !== token)
      return;
    const reply = event.ports[0];
    if (reply === undefined) return;
    if (!(event.data.bytes instanceof Uint8Array)) {
      reply.postMessage({ error: 'invalid child filesystem request' });
      reply.close();
      return;
    }
    try {
      onRequest(event.data.bytes, reply, String(event.data.caller ?? ''));
    } catch (error) {
      reply.postMessage({ error: String(error) });
      reply.close();
    }
  };
  container.addEventListener('message', listener);
  return {
    endpoint,
    routesPreview,
    dispose: () => container.removeEventListener('message', listener),
  };
}

/** `parts`: the composition's, stated in each handshake answer; omitted, the answer states none. */
export function installSyncFsInterceptor(
  scope: ServiceWorkerGlobalScope,
  parts?: readonly ServiceWorkerPart[],
): void {
  const prefix = new URL(PATH, scope.registration.scope).pathname;
  scope.addEventListener('message', (event: ExtendableMessageEvent) => {
    if (event.data?.type !== OPEN || typeof event.data.token !== 'string') return;
    const source = event.source;
    const reply = event.ports[0];
    if (reply === undefined || source === null || !('id' in source)) return;
    const endpoint = new URL(`${PATH}${source.id}/${event.data.token}`, scope.registration.scope);
    endpoint.searchParams.set('answers', 'marked');
    reply.postMessage(
      parts === undefined ? { endpoint: endpoint.href } : { endpoint: endpoint.href, parts },
    );
    reply.close();
  });
  scope.addEventListener('fetch', (event: FetchEvent) => {
    const url = new URL(event.request.url);
    if (!url.pathname.startsWith(prefix)) return;
    event.respondWith(
      (async () => {
        const [clientId, token, extra] = url.pathname.slice(prefix.length).split('/');
        if (!clientId || !token || extra !== undefined || event.request.method !== 'POST')
          return new Response('invalid child filesystem route', {
            status: 400,
            headers: ANSWERED_BY,
          });
        const client = await scope.clients.get(clientId);
        if (!client || client.type !== 'window')
          return new Response('child filesystem owner is unavailable', {
            status: 503,
            headers: ANSWERED_BY,
          });
        const bytes = new Uint8Array(await event.request.arrayBuffer());
        const channel = new MessageChannel();
        return await new Promise<Response>((resolve) => {
          const settle = (response: Response): void => {
            clearTimeout(timer);
            channel.port1.close();
            resolve(response);
          };
          const timer = setTimeout(
            () =>
              settle(
                new Response('child filesystem owner did not reply; mutation outcome unknown', {
                  status: 504,
                  headers: ANSWERED_BY,
                }),
              ),
            SYNC_FS_TIMEOUT_MS,
          );
          channel.port1.onmessage = (reply: MessageEvent) => {
            settle(
              reply.data instanceof Uint8Array
                ? new Response(reply.data as Uint8Array<ArrayBuffer>, {
                    headers: { ...ANSWERED_BY, 'Content-Type': 'application/octet-stream' },
                  })
                : new Response(String(reply.data?.error ?? 'invalid owner reply'), {
                    status: 502,
                    headers: ANSWERED_BY,
                  }),
            );
          };
          client.postMessage(
            { type: REQUEST, token, bytes, caller: url.searchParams.get('caller') ?? '' },
            [channel.port2],
          );
        });
      })(),
    );
  });
}
