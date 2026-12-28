/**
 * Whether the realm at the other end is alive. A killed process or a closed page sends no frame, but
 * its Web Locks go: a realm that talks to another holds one for life, and the peer waits for it.
 * A client that leaves while its realm lives says so in a frame.
 */
import { deferTask } from '@riftydev/io';
import { hasPortTable, portBind } from '@riftydev/io/internal/primitives';

export const REALM_LOCK_PREFIX = 'rifty:realm:';
const PORT_LOCK_PREFIX = 'rifty:port:';

/** Frames a realm posted right before it died may still be on their way: another pipe than locks. */
export const LAST_FRAMES_MS = 100;

// Read now: a guest may replace `navigator`. A page that is not a secure context has no locks, and no
// other realm that serves a port.
const locks: LockManager | undefined = globalThis.navigator?.locks;

/** Whether this host has the locks a realm's life is told by. */
export const REALM_LOCKS = locks !== undefined;

/** This realm's name in its first frames to another. */
export const REALM: string = Math.random().toString(36).slice(2);

let held: Promise<void> | undefined;
/** This realm's lock is granted. A host has that before a program starts (`realmHeld`). */
export let realmIsHeld = locks === undefined;
let leave!: () => void;
const left = new Promise<void>((resolve) => {
  leave = resolve;
});

/** Settles once this realm's lock is held: before a frame that names it. */
export function holdRealm(): Promise<void> {
  held ??= new Promise((resolve, reject) => {
    if (locks === undefined) return resolve();
    locks
      .request(REALM_LOCK_PREFIX + REALM, () => {
        realmIsHeld = true;
        resolve();
        return left;
      })
      .catch(reject);
  });
  return held;
}

/** Its program died of a signal and the realm stays for its children: its peers' connections end. */
export function leaveRealm(): void {
  leave();
}

/**
 * Calls `died` after `realm` is gone and its last frames are in, unless `over` aborts first. Its own
 * realm it does not outlive, and Node 24.16 keeps an aborted wait in the queue for good, where it
 * spins with another thread's.
 */
export function onRealmDeath(realm: string, over: AbortSignal, died: () => void): void {
  if (realm === REALM) return;
  locks
    ?.request(REALM_LOCK_PREFIX + realm, { signal: over }, () => {
      setTimeout(() => {
        if (!over.aborted) died();
      }, LAST_FRAMES_MS);
    })
    .catch(() => {}); // Over first: the wait is aborted.
}

/**
 * This realm answers on the channel `name` until the returned call. Its thread may be busy for any
 * time: the lock answers for it, as the kernel does for a listening socket.
 */
export function holdChannel(name: string): () => void {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const over = locks?.request(name, () => released).then(() => void (over && leaving.delete(over)));
  return () => {
    release();
    if (over) leaving.add(over);
  };
}
/** Of the channels given up, and not yet gone: a client of this realm would find them held. */
const leaving = new Set<Promise<void>>();

/** Whether a realm answers on the channel `name`. No `query()`: Node 24.16's tells of its own thread alone. */
export async function channelHeld(name: string): Promise<boolean> {
  const options = { mode: 'shared', ifAvailable: true } as const;
  if (locks === undefined) return false;
  return locks.request(name, options, (lock) => lock === null);
}

const takenPorts = new Map<number, () => void>();

/**
 * `listen`'s request for the lock of `port`, which this realm then holds until `leavePortLock`. Waits
 * for it until `over` aborts. A host without locks has no other realm that serves a port.
 */
export function takePortLock(port: number, over: AbortSignal, taken: () => void): void {
  const take = (resolve: () => void): void => {
    takenPorts.set(port, resolve);
    taken();
  };
  if (locks === undefined) deferTask(() => over.aborted || take(() => {}));
  const options = { signal: over };
  locks?.request(PORT_LOCK_PREFIX + port, options, () => new Promise<void>(take)).catch(() => {}); // Over first.
}

export function leavePortLock(port: number): void {
  takenPorts.get(port)?.();
  takenPorts.delete(port);
}

/**
 * `holdChannel` for the HTTP requests to `port`, where `listen` did not take its lock; the table of
 * ports, where there is one, does it.
 */
export function holdPort(port: number): () => void {
  return hasPortTable() || takenPorts.has(port) ? () => {} : holdChannel(PORT_LOCK_PREFIX + port);
}

/**
 * Who answers for `port`; 0: nobody. The table knows from the `listen` on, and which one. Without it
 * the lock says that there is one.
 */
export async function portHolder(port: number, table: boolean): Promise<number> {
  if (table) return portBind(port);
  await Promise.all(leaving);
  return (await channelHeld(PORT_LOCK_PREFIX + port)) ? 1 : 0;
}

/**
 * Whether `realm` lives: for a side that has a clock running. Node 24.16 spins while two threads each
 * wait for a lock, so of two peers only one may use {@link onRealmDeath}.
 */
export const realmAlive = async (realm: string): Promise<boolean> =>
  locks === undefined || channelHeld(REALM_LOCK_PREFIX + realm);
