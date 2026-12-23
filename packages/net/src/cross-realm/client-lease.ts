/**
 * A client's presence on one exchange with a server of another realm: a Web Lock held from before
 * its first frame until it is done with the answer. The browser frees the lock of a killed process
 * or a closed page, which can send no frame. A first frame marked `leased` has one (ADR-0631).
 */
export const CLIENT_LEASE_PREFIX = 'rifty:net-client:';

/** Runs `start` once the lease of `id` is held; the returned release ends it, or cancels `start`. */
export function holdLease(id: string, start: () => void): () => void {
  let release = (): void => {};
  let released = false;
  const held = new Promise<void>((resolve) => {
    release = () => {
      released = true;
      resolve();
    };
  });
  void navigator.locks.request(CLIENT_LEASE_PREFIX + id, () => {
    if (released) return;
    start();
    return held;
  });
  return release;
}

/** Calls `ended` when the client holding the lease of `id` lets go of it, unless stopped before. */
export function onLeaseEnd(id: string, ended: () => void): () => void {
  const watch = new AbortController();
  navigator.locks
    .request(CLIENT_LEASE_PREFIX + id, { signal: watch.signal }, () => {
      if (!watch.signal.aborted) ended();
    })
    .catch((err) => {
      if (!watch.signal.aborted) throw err;
    });
  return () => watch.abort();
}

/** One exchange as its server sees it. */
export interface ClientExchange {
  /** Aborts once the client left. */
  readonly signal: AbortSignal;
  /** The program's answer, once there is one. */
  response?: Response;
}

/**
 * Runs `answer` for the request `id`. An answer it did not read to the end (the client left, the
 * bridge refused it) is cancelled: its connection ends on the server's side too.
 */
export async function answerClient(
  id: string,
  leased: boolean,
  answer: (exchange: ClientExchange) => Promise<void>,
): Promise<void> {
  const client = new AbortController();
  const exchange: ClientExchange = { signal: client.signal };
  const stop = leased ? onLeaseEnd(id, () => client.abort()) : undefined;
  try {
    await answer(exchange);
  } finally {
    stop?.();
    // Rejects for a body that failed: it has ended.
    await exchange.response?.body?.cancel().catch(() => {});
  }
}
