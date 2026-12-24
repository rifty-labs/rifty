/**
 * Whether the realm at the other end is alive. A killed process or a closed page sends no frame, but
 * its Web Locks go: a realm that talks to another holds one for life, and the peer waits for it.
 * A client that leaves while its realm lives says so in a frame.
 */
export const REALM_LOCK_PREFIX = 'rifty:realm:';
const PORT_LOCK_PREFIX = 'rifty:port:';

/** Frames a realm posted right before it died may still be on their way: another pipe than locks. */
export const LAST_FRAMES_MS = 100;

// Read now: a guest may replace `navigator`. A page that is not a secure context has no locks, and no
// other realm that serves a port.
const locks: LockManager | undefined = globalThis.navigator?.locks;

/** This realm's name in its first frames to another. */
export const REALM: string = Math.random().toString(36).slice(2);

let held: Promise<void> | undefined;

/** Settles once this realm's lock is held: before a frame that names it. */
export function holdRealm(): Promise<void> {
  held ??= new Promise((resolve, reject) => {
    if (locks === undefined) return resolve();
    locks
      .request(REALM_LOCK_PREFIX + REALM, () => {
        resolve();
        return new Promise(() => {});
      })
      .catch(reject);
  });
  return held;
}

/** Calls `died` after `realm` is gone and its last frames are in, unless `over` aborts first. */
export function onRealmDeath(realm: string, over: AbortSignal, died: () => void): void {
  locks
    ?.request(REALM_LOCK_PREFIX + realm, { signal: over }, () => {
      setTimeout(() => {
        if (!over.aborted) died();
      }, LAST_FRAMES_MS);
    })
    .catch(() => {}); // Over first: the wait is aborted.
}

/**
 * This realm answers for `port` until the returned call. Its thread may be busy for any time: the
 * lock answers for it, as the kernel does for a listening socket.
 */
export function holdPort(port: number): () => void {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  void locks?.request(PORT_LOCK_PREFIX + port, () => released);
  return release;
}

/**
 * The realm that answers for `port` at the call. `left` settles once it lets go of the port, or died,
 * and its last frames are in; it stays pending where there is none, and rejects if `over` aborts first.
 * No `query()`: Node 24.16's tells of its own thread alone.
 */
export function watchPort(
  port: number,
  over: AbortSignal,
): { readonly held: Promise<boolean>; readonly left: Promise<void> } {
  const name = PORT_LOCK_PREFIX + port;
  const now = { mode: 'shared', ifAvailable: true } as const;
  // Both in one turn: nobody comes between them.
  const held = (async () => (await locks?.request(name, now, (lock) => lock === null)) ?? false)();
  const freed = (async () => locks?.request(name, { mode: 'shared', signal: over }, () => {}))();
  freed.catch(() => {});
  const left = held.then(async (wasHeld) => {
    if (!wasHeld) return new Promise<void>(() => {});
    await freed;
    await new Promise((resolve) => setTimeout(resolve, LAST_FRAMES_MS));
    over.throwIfAborted();
  });
  return { held, left };
}
