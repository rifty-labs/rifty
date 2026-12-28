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
  return 'WorkerGlobalScope' in browserGlobals();
}

/** A dedicated Worker's own members an assignment replaces: nothing tells it from a new name. */
const REPLACED =
  /^(?:name|postMessage|close|(?:request|cancel)AnimationFrame|webkitRequestFileSystem(?:Sync)?|webkitResolveLocalFileSystem(?:Sync)?URL)$/u;
const sourceOf = Function.prototype.toString;

/**
 * Whether an own property of the global is somebody's assignment, not the browser's: that has its other
 * names on the prototypes, not enumerable (an interface; so after an assignment too) or as native accessors.
 */
function isAssigned(realm: object, name: string, property: PropertyDescriptor): boolean {
  if (REPLACED.test(name) || name in Object.getPrototypeOf(realm)) return false;
  const accessor = property.get ?? property.set;
  if (accessor === undefined) return !!property.enumerable;
  const own = Object.getOwnPropertyDescriptor(accessor, 'name')?.value;
  const native = /\{\s*\[native code\]\s*\}$/u.test(sourceOf.call(accessor));
  return !(native && (own === `get ${name}` || own === `set ${name}`));
}

/** An operation or accessor of the global, to run on it whatever its `this`; a constructor stays itself. */
export function boundToGlobal<T>(value: T): T {
  return typeof value === 'function' && !Object.hasOwn(value, 'prototype')
    ? Object.defineProperty(value.bind(globalThis), 'name', {
        ...Object.getOwnPropertyDescriptor(value, 'name'),
      })
    : value;
}

/**
 * Once, in a Worker that runs programs, before the first: every name the global has and Node's lacks
 * moves to {@link browserGlobals}, so a name a later Chromium adds goes too. One the embedder put there
 * goes as well, or stays with `keepAssigned`. Node's names a prototype has (`queueMicrotask`, `crypto`) become
 * the global's own, as in Node: fake timers and jest's environments take own names only.
 */
export function hideBrowserGlobals(nodeNames: ReadonlySet<string>, keepAssigned = false): void {
  const realm = globalThis;
  if (!isWorker() || realmRecord[KEY] !== undefined) return;
  const onRealm = ({ value, get, set }: PropertyDescriptor): PropertyDescriptor => ({
    ...(get === undefined
      ? { value: boundToGlobal(value), writable: true }
      : { get: boundToGlobal(get), set: boundToGlobal(set) }),
    configurable: true,
  });
  // Over the realm: what Node has too is read where it is.
  const hidden = Object.create(realm) as typeof globalThis;
  let owner: object = realm;
  while (owner !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(owner)) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, name) as PropertyDescriptor;
      if (nodeNames.has(name)) {
        if (!Object.hasOwn(realm, name))
          Object.defineProperty(realm, name, { ...onRealm(descriptor), enumerable: true });
        continue;
      }
      if (keepAssigned && owner === realm && isAssigned(realm, name, descriptor)) continue;
      const everyTargets = owner === EventTarget.prototype && NODE_EVENT_TARGET.has(name);
      if (!everyTargets && !Reflect.deleteProperty(owner, name)) continue;
      Object.defineProperty(hidden, name, onRealm(descriptor));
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
