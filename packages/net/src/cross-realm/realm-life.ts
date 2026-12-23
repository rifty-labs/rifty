/**
 * Whether the realm at the other end is alive. A killed process or a closed page sends no frame, but
 * its Web Locks go: a realm that talks to another holds one for life, and the peer waits for it.
 * A client that leaves while its realm lives says so in a frame.
 */
export const REALM_LOCK_PREFIX = 'rifty:realm:';

/** Frames a realm posted right before it died may still be on their way: another pipe than locks. */
export const LAST_FRAMES_MS = 100;

// Read now: a guest may replace `navigator`.
const { navigator } = globalThis;

/** This realm's name in its first frames to another. */
export const REALM: string = Math.random().toString(36).slice(2);

let held: Promise<void> | undefined;

/** Settles once this realm's lock is held: before a frame that names it. */
export function holdRealm(): Promise<void> {
  held ??= new Promise((resolve, reject) => {
    navigator.locks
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
  navigator.locks
    .request(REALM_LOCK_PREFIX + realm, { signal: over }, () => {
      setTimeout(() => {
        if (!over.aborted) died();
      }, LAST_FRAMES_MS);
    })
    .catch(() => {}); // Over first: the wait is aborted.
}
