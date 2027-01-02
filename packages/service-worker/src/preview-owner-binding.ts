/**
 * Seam between the SW's preview interceptor and the realm that owns the
 * `/preview/<port>/*` handler (ADR-0125). {@link FirstWindowOwnerBinding}
 * (`./owner-binding-window.ts`) is the only one here: the owner is a window
 * `Client` whose `setupPreviewBridge` posts `rifty:preview:ready` on mount,
 * heartbeat and `controllerchange`, and `rifty:preview:goodbye` on teardown. A
 * host may give its own by `MessageHandlerHooks.binding`.
 *
 * `resolveOwner` carries `port`: falsy-clientId traffic goes to the one ready
 * window that named the port (ADR-0160). `subscribeReadiness` returns a
 * {@link ReadinessSignal} that MUST be safe across concurrent in-flight fetches
 * (no shared mutable cursor beyond the monotonic `nextRequestId`).
 */

/**
 * Outcome of {@link ReadinessSignal.waitForReady}.
 *
 *  - `'ready'` — owner ready to receive requests.
 *  - `'timeout'` — timeout fired before readiness arrived.
 *  - `'mismatch'` — owner posted a `rifty:preview:ready` whose frame/routing
 *    version did not match this SW's pair (ADR-0040).
 *  - `'gone'` — owner left while waiting. Distinct from `'timeout'` so
 *    route-preview returns a clearer 503. Of a host's own binding only: the
 *    window binding says `'timeout'` for a goodbye.
 */
export type ReadinessOutcome = 'ready' | 'timeout' | 'mismatch' | 'gone';

/**
 * Per-binding shared state the route-preview pipeline reads to gate each
 * fetch. Owned by the binding instance — each `createPreviewInterceptor` has
 * its own {@link ReadinessSignal} so tests in one process don't bleed state.
 */
export interface ReadinessSignal {
  /** Is `ownerId` currently considered ready? */
  isReady(ownerId: string): boolean;
  /** Has `ownerId` posted a mismatched protocol version? */
  isMismatched(ownerId: string): boolean;
  /**
   * Wait until the owner is ready, `timeoutMs` elapses, or the owner is gone.
   * Never rejects. Concurrent waiters for the same `ownerId` resolve together.
   */
  waitForReady(ownerId: string, timeoutMs: number): Promise<ReadinessOutcome>;
  /**
   * Next outbound request id for `rifty:preview:request` frames. Per-binding
   * counter so bindings in one process (tests) don't share monotonic state.
   */
  nextRequestId(): number;
}

/**
 * Handle returned by {@link PreviewOwnerBinding.subscribeReadiness}: the live
 * readiness signal plus a teardown that removes the binding's scope listeners.
 */
export interface ReadinessSubscription {
  readonly readiness: ReadinessSignal;
  teardown(): void;
}

/**
 * Shared binding interface — the seam every preview interceptor sits on.
 * Stateful: each {@link subscribeReadiness} attaches listeners and returns a
 * {@link ReadinessSubscription} tied to them.
 */
export interface PreviewOwnerBinding {
  /**
   * Identify the owning {@link Client} for a preview fetch.
   *
   * @param scope - SW global scope (provides `clients`).
   * @param request - Fetch request being routed. Window binding ignores it.
   * @param clientId - Owner-attribution sentinel synthesized by the
   *   interceptor, NOT the raw event id (ADR-0125): a real client id = direct
   *   attribution; `''` = anonymous-but-embedded preview traffic (window
   *   port-key, then fallback + ready-window preference); `null` = copied
   *   top-level / unknown frame context (the one window owner of the port,
   *   503 on ambiguity). ADR-0160: a window whose clientId the SW served a
   *   `/preview/<port>/` document is anti-hijack-rejected from the ready set, so
   *   it can never become a port owner here.
   * @param port - Preview port from the matched URL (`/preview/<port>/…`).
   *   Window binding port-keys falsy-clientId preview traffic by it (ADR-0160).
   * @returns Owning client, or `null` if none resolved (route-preview turns
   *   `null` into HTTP 503).
   */
  resolveOwner(
    scope: ServiceWorkerGlobalScope,
    request: Request,
    clientId: string | null,
    port: number,
  ): Promise<Client | null>;

  /**
   * Does the project that `ownerId` answers for on `port` listen on `other` too? By what the owner
   * named itself, so another tab on `other` changes nothing. A binding without it: `port` alone.
   */
  ownsTogether?(
    scope: ServiceWorkerGlobalScope,
    ownerId: string,
    port: number,
    other: number,
  ): Promise<boolean>;

  /**
   * May some project listen on `port`? At once: a request the service worker takes cannot go back to the browser,
   * and its own `fetch` is another (no question to the user, its own COEP). A binding without it: may be.
   */
  mayServe?(scope: ServiceWorkerGlobalScope, port: number): boolean;

  /**
   * Attach the binding's readiness listeners to `scope` and return a live
   * {@link ReadinessSignal} the route-preview pipeline gates on. Multiple
   * subscriptions per scope are supported (tests); each carries its own state.
   */
  subscribeReadiness(scope: ServiceWorkerGlobalScope): ReadinessSubscription;
}
