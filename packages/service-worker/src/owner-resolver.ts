/**
 * Resolve the window that owns the process registered for a `/preview/<port>/*`
 * fetch: an injectable part of {@link FirstWindowOwnerBinding}.
 *
 * Implementations MUST return `null` when no owner resolves; the route-preview
 * path translates that to an HTTP 503.
 *
 * @param scope - SW global scope (provides `clients`).
 * @param request - Fetch being routed. Reserved for URL-keyed resolvers; the
 *   default resolver ignores it.
 * @param clientId - Owner attribution from the interceptor: a real client id,
 *   or the `''`/`null` no-attribution sentinels (both take the first-window
 *   fallback here; ADR-0125 records the sentinel split). ADR-0031.
 */
export interface PreviewOwnerResolver {
  resolveOwner(
    scope: ServiceWorkerGlobalScope,
    request: Request,
    clientId: string | null,
  ): Promise<Client | null>;
}

// Warn-once-per-scope for the no-clientId fallback: visible without spamming
// every fetch. Keyed by scope identity, stable across the SW's lifetime.
const fallbackWarned = new WeakSet<ServiceWorkerGlobalScope>();

/**
 * Default resolver, preserving M10 routing behaviour.
 *
 * Prefers the `FetchEvent` `clientId`. Falls back to the first controlled
 * window only when the event has no id; in a multi-window page this *will*
 * misroute, hence the warn-once (ADR-0031).
 *
 * The fallback order, the dedup key shape, and the warn-once semantics are
 * part of the routing contract pinned by `SW_ROUTING_VERSION` (ADR-0040);
 * changing any requires bumping that constant so peer drift is caught at
 * handshake time instead of silently misrouting.
 */
export class FirstWindowOwnerResolver implements PreviewOwnerResolver {
  async resolveOwner(
    scope: ServiceWorkerGlobalScope,
    _request: Request,
    clientId: string | null,
  ): Promise<Client | null> {
    if (clientId) {
      const direct = (await scope.clients.get(clientId)) as Client | undefined;
      if (direct) return direct;
    }
    const all = await scope.clients.matchAll({
      type: 'window',
      includeUncontrolled: false,
    });
    if (all.length === 0) return null;
    if (!fallbackWarned.has(scope)) {
      fallbackWarned.add(scope);
      // eslint-disable-next-line no-console
      console.warn(
        '[rifty/service-worker] preview fetch had no clientId; falling back to first controlled window',
      );
    }
    return all[0] ?? null;
  }
}
