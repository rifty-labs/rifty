import { realmRecord } from './realm-record.ts';

const KEY = 'browserGlobals';
/** What every `EventTarget` has in Node too: the global's go behind what Node's global reads there. */
const NODE_EVENT_TARGET = new Map<string, unknown>([
  ['constructor', Object],
  ['addEventListener', undefined],
  ['dispatchEvent', undefined],
  ['removeEventListener', undefined],
]);

/**
 * The browser's globals for rifty's own code: once a guest program can run, the global has Node's names
 * only ({@link hideBrowserGlobals}). Read at the call, or at load: a lazy chunk loads after that. What Node
 * has too (`navigator`, `crypto`, `performance`) is read off the global: its getter takes no other `this`.
 */
export function browserGlobals(): typeof globalThis {
  return (realmRecord[KEY] as typeof globalThis | undefined) ?? globalThis;
}

/** A Worker's realm, before and after {@link hideBrowserGlobals}. */
export function isWorker(): boolean {
  return (browserGlobals() as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== undefined;
}

/** A dedicated Worker's own members an assignment replaces: the value there is no sign of whose the name is. */
const REPLACED = new Set([
  'name',
  'postMessage',
  'close',
  'requestAnimationFrame',
  'cancelAnimationFrame',
]);
const sourceOf = Function.prototype.toString;
const isNative = (value: unknown, name: string): boolean =>
  typeof value === 'function' &&
  [name, `get ${name}`, `set ${name}`].includes(value.name) &&
  /\{\s*\[native code\]\s*\}$/u.test(sourceOf.call(value));

/**
 * Whether an own property of the global is somebody's assignment, not the browser's: that has its names
 * on the prototypes, not enumerable (an interface; so after an assignment too) or native by that name.
 */
function isAssigned(realm: object, name: string, property: PropertyDescriptor): boolean {
  if (REPLACED.has(name) || name in Object.getPrototypeOf(realm)) return false;
  const { get, set, value, enumerable } = property;
  return get || set ? !isNative(get ?? set, name) : !!enumerable && !isNative(value, name);
}

/**
 * Once, in a Worker that runs programs, before the first: every name the global has and Node's lacks
 * moves to {@link browserGlobals}, so a name a later Chromium adds goes too. One the embedder put there
 * goes as well, or stays with `keepAssigned`.
 */
export function hideBrowserGlobals(nodeNames: ReadonlySet<string>, keepAssigned = false): void {
  const realm = globalThis;
  if (!isWorker() || realmRecord[KEY] !== undefined) return;
  // An operation or accessor of the global runs on it; a constructor stays itself.
  const bound = <T>(value: T): T =>
    typeof value === 'function' && !Object.hasOwn(value, 'prototype') ? value.bind(realm) : value;
  // Over the realm: what Node has too is read where it is.
  const hidden = Object.create(realm) as typeof globalThis;
  let owner: object = realm;
  while (owner !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(owner)) {
      if (nodeNames.has(name)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(owner, name) as PropertyDescriptor;
      if (keepAssigned && owner === realm && isAssigned(realm, name, descriptor)) continue;
      const everyTargets = owner === EventTarget.prototype && NODE_EVENT_TARGET.has(name);
      if (!everyTargets && !Reflect.deleteProperty(owner, name)) continue;
      const { value, get, set } = descriptor;
      Object.defineProperty(hidden, name, {
        ...(get === undefined
          ? { value: bound(value), writable: true }
          : { get: bound(get), set: bound(set) }),
        configurable: true,
      });
      if (everyTargets)
        Object.defineProperty(realm, name, {
          value: NODE_EVENT_TARGET.get(name),
          writable: true,
          configurable: true,
        });
    }
    owner = Object.getPrototypeOf(owner) as object;
  }
  realmRecord[KEY] = hidden;
}
