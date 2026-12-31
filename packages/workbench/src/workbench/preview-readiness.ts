interface PreviewAdvertisementBase {
  readonly ownerToken: string;
  readonly port: number;
  readonly url: string;
  readonly label: string;
  readonly source: 'dev-server' | 'preview' | 'node';
  readonly sid: string;
  readonly previewScope?: string;
}

export type PreviewAdvertisement = PreviewAdvertisementBase &
  (
    | { readonly ptySid: string; readonly ptyRid: string }
    | { readonly ptySid?: never; readonly ptyRid?: never }
  );

export interface PreviewHandle {
  readonly port: number;
  readonly url: string;
}

export class PreviewReadinessClosedError extends Error {
  constructor() {
    super('Preview readiness is closed');
    this.name = 'PreviewReadinessClosedError';
  }
}

export class PreviewReadinessBusyError extends Error {
  constructor() {
    super('Preview readiness already has a pending wait');
    this.name = 'PreviewReadinessBusyError';
  }
}

/** `ok`: the program answered, whatever its status. */
export interface PreviewProbe {
  readonly ok: boolean;
  readonly status: number;
  /** Of a 502 the program did not give: what the bridge says of it. */
  readonly reason?: string;
  /** The service worker changed around this answer: only another probe tells whose it is. */
  readonly unsettled?: true;
}

/** Between two asks while nothing serves the advertised port. */
const ASK_AGAIN_MS = 100;

export interface PreviewReadinessDependencies {
  readonly timeoutMs: number;
  subscribe(listener: (entries: readonly PreviewAdvertisement[]) => void): () => void;
  requestSnapshot(): void;
  mountRoute(entry: PreviewAdvertisement): () => void;
  proveServiceWorkerControl(signal: AbortSignal): Promise<void>;
  probe(url: string, signal: AbortSignal): Promise<PreviewProbe>;
}

export interface PreviewReadiness {
  waitFor(options: {
    readonly ownerToken: string;
    readonly ptySid: string;
    readonly ptyRid: string;
    readonly matches: (entry: PreviewAdvertisement) => boolean;
  }): Promise<PreviewHandle>;
  close(): Promise<void>;
}

export function createPreviewReadiness(
  dependencies: PreviewReadinessDependencies,
): PreviewReadiness {
  if (!Number.isFinite(dependencies.timeoutMs) || dependencies.timeoutMs <= 0) {
    throw new RangeError('Preview readiness timeout must be a positive finite number');
  }

  type Wait = {
    readonly ownerToken: string;
    readonly ptySid: string;
    readonly ptyRid: string;
    readonly matches: (entry: PreviewAdvertisement) => boolean;
    readonly promise: Promise<PreviewHandle>;
    readonly resolve: (handle: PreviewHandle) => void;
    readonly reject: (error: Error) => void;
    settled: boolean;
  };
  type Attempt = {
    readonly key: string;
    readonly abort: AbortController;
    readonly tearDown: () => void;
    timeout?: ReturnType<typeof setTimeout>;
    failure?: Error;
  };

  let closed = false;
  let closePromise: Promise<void> | null = null;
  let wait: Wait | null = null;
  /** Each advertised port is proved on its own: one that does not answer holds up no other. */
  const attempts = new Map<string, Attempt>();
  let unsubscribe: (() => void) | null = null;
  let reconciling = false;
  let subscribing = false;
  let queuedEntries: readonly PreviewAdvertisement[] | null = null;
  let closeResolve: (() => void) | null = null;
  let closeReject: ((reason?: unknown) => void) | null = null;
  let closeFinished = false;
  let routeWasMounted = false;

  const asError = (error: unknown): Error =>
    error instanceof Error ? error : new Error(String(error));

  const keyOf = (entry: PreviewAdvertisement): string =>
    JSON.stringify([
      entry.ownerToken,
      entry.port,
      entry.url,
      entry.source,
      entry.sid,
      entry.previewScope ?? null,
      entry.ptySid ?? null,
      entry.ptyRid ?? null,
    ]);

  const detachSubscription = (): Error | null => {
    const detach = unsubscribe;
    unsubscribe = null;
    if (detach === null) return null;
    try {
      detach();
      return null;
    } catch (error) {
      return asError(error);
    }
  };

  const isLive = (current: Attempt): boolean => attempts.get(current.key) === current;

  const releaseAttempts = (released: readonly Attempt[], reason: Error): Error[] =>
    released.flatMap((current) => {
      if (!isLive(current)) return [];
      attempts.delete(current.key);
      clearTimeout(current.timeout);
      current.abort.abort(reason);
      try {
        current.tearDown();
        return [];
      } catch (error) {
        return [asError(error)];
      }
    });

  const finishClose = (): void => {
    if (!closed || closeFinished || reconciling || subscribing) return;
    closeFinished = true;
    const error = new PreviewReadinessClosedError();
    const errors = releaseAttempts([...attempts.values()], error);
    const subscriptionError = detachSubscription();
    if (subscriptionError !== null) errors.push(subscriptionError);
    void (async () => {
      if (routeWasMounted) {
        try {
          await dependencies.proveServiceWorkerControl(new AbortController().signal);
        } catch (proofError) {
          errors.push(asError(proofError));
        }
      }
      if (errors.length === 0) {
        closeResolve?.();
        return;
      }
      closeReject?.(
        new AggregateError(
          errors,
          `Preview readiness close failed: ${errors.map((candidate) => candidate.message).join('; ')}`,
        ),
      );
    })();
  };

  const fail = (error: Error): void => {
    const pending = wait;
    if (pending === null || pending.settled) return;
    pending.settled = true;
    const errors = [error, ...releaseAttempts([...attempts.values()], error)];
    const subscriptionError = detachSubscription();
    if (subscriptionError !== null) errors.push(subscriptionError);
    pending.reject(
      errors.length === 1
        ? error
        : new AggregateError(errors, errors.map((candidate) => candidate.message).join('; ')),
    );
  };

  /** The wait fails with its last port, once the list it has is read to the end. */
  const failIfNoneIsLeft = (): void => {
    if (reconciling) return;
    const failures = [...attempts.values()].map(({ failure }) => failure);
    const last = failures.at(-1);
    if (last !== undefined && !failures.includes(undefined)) fail(last);
  };

  const giveUp = (current: Attempt, failure: Error): void => {
    current.failure = failure;
    clearTimeout(current.timeout);
    current.abort.abort(failure);
    failIfNoneIsLeft();
  };

  const candidatesFor = (
    entries: readonly PreviewAdvertisement[],
    pending: Wait,
  ): PreviewAdvertisement[] =>
    entries.filter(
      (entry) =>
        !pending.settled &&
        !closed &&
        entry.ownerToken === pending.ownerToken &&
        entry.ptySid === pending.ptySid &&
        entry.ptyRid === pending.ptyRid &&
        pending.matches(entry),
    );

  const beginAttempt = (entry: PreviewAdvertisement, pending: Wait): void => {
    const abort = new AbortController();
    let tearDown: () => void;
    try {
      tearDown = dependencies.mountRoute(entry);
    } catch (error) {
      fail(asError(error));
      return;
    }
    routeWasMounted = true;
    const current: Attempt = { key: keyOf(entry), abort, tearDown };
    attempts.set(current.key, current);
    if (pending.settled || closed || wait !== pending) return;
    let last = '';
    current.timeout = setTimeout(
      () =>
        giveUp(
          current,
          new Error(`Preview readiness timed out after ${dependencies.timeoutMs}ms${last}`),
        ),
      dependencies.timeoutMs,
    );
    const ended = () => abort.signal.aborted || pending.settled || closed;

    void (async () => {
      try {
        await dependencies.proveServiceWorkerControl(abort.signal);
        if (ended()) return;
        for (;;) {
          const response = await dependencies.probe(entry.url, abort.signal);
          if (ended()) return;
          if (response.ok) break;
          if (response.unsettled === true)
            last = `: HTTP ${response.status}, the service worker changed while it answered`;
          else if (response.status === 502)
            // Vite 8 closes its port and opens it again before it serves. Not left to the
            // advertisement: closed and opened at once, it does not change.
            last = `: HTTP 502, ${response.reason}`;
          else
            throw new Error(`Preview readiness routed proof failed with HTTP ${response.status}`);
          await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
          if (ended()) return;
        }
        pending.settled = true;
        // Their routes go with this one's, at close.
        for (const { timeout, abort } of attempts.values()) {
          clearTimeout(timeout);
          abort.abort(new Error('A preview has answered'));
        }
        pending.resolve({ port: entry.port, url: entry.url });
      } catch (error) {
        if (!ended()) giveUp(current, asError(error));
      }
    })();
  };

  const reconcileOnce = (entries: readonly PreviewAdvertisement[]): void => {
    const pending = wait;
    if (pending === null || pending.settled || closed) return;
    let candidates: PreviewAdvertisement[];
    try {
      candidates = candidatesFor(entries, pending);
    } catch (error) {
      fail(asError(error));
      return;
    }
    const ended = () => pending.settled || closed || wait !== pending;
    if (ended()) return;
    const keys = new Set(candidates.map(keyOf));
    const [releaseError] = releaseAttempts(
      [...attempts.values()].filter(({ key }) => !keys.has(key)),
      new Error('Preview advertisement was revoked'),
    );
    if (releaseError !== undefined) fail(releaseError);
    for (const candidate of candidates) {
      if (ended()) return;
      if (!attempts.has(keyOf(candidate))) beginAttempt(candidate, pending);
    }
  };

  const reconcile = (entries: readonly PreviewAdvertisement[]): void => {
    queuedEntries = entries;
    if (reconciling) return;
    reconciling = true;
    try {
      while (queuedEntries !== null) {
        const next = queuedEntries;
        queuedEntries = null;
        reconcileOnce(next);
        if (closed || wait?.settled === true) queuedEntries = null;
      }
    } catch (error) {
      queuedEntries = null;
      fail(asError(error));
    } finally {
      reconciling = false;
      failIfNoneIsLeft();
      finishClose();
    }
  };

  return {
    waitFor(options) {
      if (closed) return Promise.reject(new PreviewReadinessClosedError());
      if (wait !== null) return Promise.reject(new PreviewReadinessBusyError());

      let resolve!: (handle: PreviewHandle) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<PreviewHandle>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      void promise.catch(() => {});
      const pending: Wait = {
        ownerToken: options.ownerToken,
        ptySid: options.ptySid,
        ptyRid: options.ptyRid,
        matches: options.matches,
        promise,
        resolve,
        reject,
        settled: false,
      };
      wait = pending;
      let attaching = true;
      let synchronousEntries: readonly PreviewAdvertisement[] | null = null;
      const listener = (entries: readonly PreviewAdvertisement[]): void => {
        if (attaching) {
          synchronousEntries = entries;
          return;
        }
        reconcile(entries);
      };
      subscribing = true;
      try {
        unsubscribe = dependencies.subscribe(listener);
        subscribing = false;
        attaching = false;
        if (synchronousEntries !== null) reconcile(synchronousEntries);
        if (!pending.settled && !closed) dependencies.requestSnapshot();
      } catch (error) {
        subscribing = false;
        attaching = false;
        fail(asError(error));
      } finally {
        finishClose();
      }
      return promise;
    },

    close() {
      if (closePromise !== null) return closePromise;
      let resolve!: () => void;
      let reject!: (reason?: unknown) => void;
      closePromise = new Promise<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      closeResolve = resolve;
      closeReject = reject;
      void closePromise.catch(() => {});
      closed = true;
      const error = new PreviewReadinessClosedError();
      const pending = wait;
      if (pending !== null && !pending.settled) {
        pending.settled = true;
        pending.reject(error);
      }
      finishClose();
      return closePromise;
    },
  };
}
