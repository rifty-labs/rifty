import { isSignalName } from '@riftydev/io';
import { captureAsyncContext } from '@riftydev/io/internal';
import { captureStackHook, isStackProjectionOf } from './error-stack-hook.ts';
import { returnSpawnMethods } from './spawn-methods.ts';
import { readRuntimeGlobal } from './worker-globals.ts';

const realm = globalThis;
const ownKeys = Reflect.ownKeys;
const getPrototype = Reflect.getPrototypeOf;
const setPrototype = Reflect.setPrototypeOf;
const is = Object.is;
const reflectDefinePropertyPrimordial = Reflect.defineProperty;
const reflectDeletePropertyPrimordial = Reflect.deleteProperty;
const reflectIsExtensiblePrimordial = Reflect.isExtensible;
const ownDescriptor = Reflect.getOwnPropertyDescriptor;

// ToPropertyDescriptor also reads inherited fields, including guest accessors.
function descriptorOf(target: object, key: PropertyKey) {
  const descriptor = ownDescriptor(target, key);
  if (descriptor) setPrototype(descriptor, null);
  return descriptor;
}

// Node v24 lib/internal/process/execution.js runScriptInContext: the globals `[eval]` defines.
export const NODE_EVAL_CJS_BINDINGS = [
  'require',
  'module',
  'exports',
  '__filename',
  '__dirname',
] as const;
/**
 * The builtin modules `node -e`/`-p` also has as lazy globals (Node's `addBuiltinLibsToObject`):
 * the public ones Node's global object does not have already. `crypto`: `node-eval-globals.ts`.
 */
export const NODE_EVAL_BUILTIN_GLOBALS: readonly string[] =
  `assert async_hooks buffer child_process cluster constants dgram diagnostics_channel dns domain
  events fs http http2 https inspector net os path perf_hooks punycode querystring readline repl
  stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib
  node:sea node:sqlite node:test`.split(/\s+/u);
/** What `import()` in eval source is rewritten to: as long as `import`, so columns stay Node's. */
export const NODE_EVAL_IMPORT = '$rimp0';
const ErrorPrimordial = Error;
/** What a console line has and a Node program does not (`runtime-program.ts`). */
const CONSOLE_MIRRORS = [
  ['require', 'require'],
  ['__riftyImport', 'import'],
] as const;

/**
 * A host running Node processes in place in a reused realm opens this before
 * guest code: the console's `require` and `__riftyImport` are hidden (a Node process
 * has neither). Eval bindings, Error stack slots (ADR-0581) and the supplied
 * process's own descriptors are restored on exit. A new or changed locked
 * global also retires this realm after the command.
 * `unrestored` names a binding it could not return (a guest made it
 * non-configurable). `retire` says a process or Error slot (any attribute) or
 * `Error`'s extensibility changed and could not be put back (a frozen,
 * sealed or non-extensible `Error`): the program's own result stands, the
 * realm must not serve the next process.
 */
export interface NodeProcessGlobalsRestore {
  readonly unrestored: string | null;
  /** ADR-0581 / 0601 also retire on failure. Other losses wait for a successful flush. */
  readonly retire: boolean | 'after-flush';
  /**
   * An Error or arch/platform slot whose value (or accessors) could not be put back, in words, e.g.
   * `Error.prepareStackTrace = f; Object.freeze(Error)`: a later in-place process would
   * observe this process's value. Only attributes or extensibility lost (a sealed but
   * writable slot gets its value back): null.
   */
  readonly lostValue: string | null;
}

export function captureNodeProcessGlobals(
  evaluates: boolean,
  process?: object,
): () => NodeProcessGlobalsRestore {
  const hidden = CONSOLE_MIRRORS.flatMap(([name, key]) => {
    const published = readRuntimeGlobal(key);
    const mirror = descriptorOf(realm, name);
    if (published === null || mirror?.value !== published) return [];
    return reflectDeletePropertyPrimordial(realm, name) ? [[name, mirror] as const] : [];
  });
  const prior = evaluates
    ? [...NODE_EVAL_CJS_BINDINGS, ...NODE_EVAL_BUILTIN_GLOBALS, NODE_EVAL_IMPORT].map(
        (key) => [key, descriptorOf(realm, key)] as const,
      )
    : [];
  const restoreErrors = captureSlots(ErrorPrimordial, 'Error', [
    'prepareStackTrace',
    'stackTraceLimit',
  ]);
  const restoreHook = captureStackHook();
  const restoreIdentity = process && captureNodeProcessIdentity(process);
  const errorExtensible = reflectIsExtensiblePrimordial(ErrorPrimordial);
  return () => {
    let unrestored: string | null = null;
    const hookLost = !restoreHook();
    const errors = restoreErrors();
    const identity = restoreIdentity?.();
    const retire =
      errors.retire ||
      identity?.identityLost === true ||
      (errorExtensible && !reflectIsExtensiblePrimordial(ErrorPrimordial)) ||
      (identity?.retire ? 'after-flush' : false);
    const lostValue =
      errors.lostValue ??
      (hookLost
        ? 'Error.prepareStackTrace changed and made read-only and non-configurable'
        : null) ??
      identity?.lostValue ??
      null;
    for (const [key, descriptor] of prior) {
      const restored =
        descriptor === undefined
          ? reflectDeletePropertyPrimordial(realm, key)
          : reflectDefinePropertyPrimordial(realm, key, descriptor);
      if (!restored) unrestored ??= key;
    }
    for (const [name, mirror] of hidden) {
      if (
        descriptorOf(realm, name) === undefined &&
        !reflectDefinePropertyPrimordial(realm, name, mirror)
      )
        unrestored ??= name;
    }
    return { unrestored, retire, lostValue };
  };
}

/** What Node emits as a process ends: the one that ends hears it, never another. */
const endsProcess = (event: PropertyKey): boolean =>
  event === 'exit' || event === 'beforeExit' || isSignalName(event);

/** runBin shares these slots but keeps its console require and Error lifetime. */
export function captureNodeProcessIdentity(process: object) {
  const restore = captureSlots(process, 'process');
  // removeAllListeners swaps the table. Keep the captured table out of the guest's reach.
  const table = descriptorOf(process, '_events');
  const events: unknown = table?.value;
  if (table && events && typeof events === 'object') {
    const copy: Record<PropertyKey, unknown> = Object.assign(Object.create(null), events);
    // The page's listeners of its own end are not this process's. Those of an error stay: whose the
    // error is, the page's or the command's, is not told apart yet
    // (`backlog/distribution/no-coi-command-unhandled-rejection-exit`).
    for (const key of ownKeys(copy)) {
      if (endsProcess(key)) reflectDeletePropertyPrimordial(copy, key);
      else if (Array.isArray(copy[key])) copy[key] = copy[key].slice();
    }
    table.value = copy;
    reflectDefinePropertyPrimordial(process, '_events', table);
    const count = descriptorOf(process, '_eventsCount');
    if (count && typeof count.value === 'number') {
      count.value = ownKeys(copy).length;
      reflectDefinePropertyPrimordial(process, '_eventsCount', count);
    }
  }
  const prototype = getPrototype(process);
  const chdir = descriptorOf(process, 'chdir')?.value;
  const chdirPrototype = typeof chdir === 'function' ? getPrototype(chdir) : undefined;
  const extensible = reflectIsExtensiblePrimordial(process);
  // Configurable globals stay shared. A configurable → locked transition
  // always differs, so only already locked slots need a before image.
  const locked: Record<PropertyKey, PropertyDescriptor> = Object.create(null);
  for (const key of ownKeys(realm)) {
    const d = ownDescriptor(realm, key);
    if (d?.configurable === false) {
      setPrototype(d, null);
      locked[key] = d;
    }
  }
  const endAsyncContext = captureAsyncContext();
  return () => {
    const result = restore();
    // The next program pays for no `AsyncLocalStorage` of this one, and gets none of what it put over it.
    if (!endAsyncContext()) result.retire = true;
    const spawns = returnSpawnMethods();
    if (spawns) result.retire = true;
    if (spawns === 'replaced')
      result.lostValue ??= 'a spawn method of child_process replaced and made read-only';
    if (!setPrototype(process, prototype)) result.retire = true;
    if (chdirPrototype !== undefined && !setPrototype(chdir, chdirPrototype)) result.retire = true;
    if (extensible && !reflectIsExtensiblePrimordial(process)) result.retire = true;
    for (const key of ownKeys(realm)) {
      const d = ownDescriptor(realm, key);
      if (d?.configurable !== false) continue;
      setPrototype(d, null);
      if (!sameDescriptor(d, locked[key])) {
        result.retire = true;
        break;
      }
    }
    return result;
  };
}

function captureSlots(target: object, name: string, selected?: readonly string[]) {
  const keys = selected ?? ownKeys(target);
  const slots: Record<PropertyKey, PropertyDescriptor | undefined> = Object.create(null);
  for (const key of keys) slots[key] = descriptorOf(target, key);
  return () => {
    let identityLost = false;
    let retire = false;
    let lostValue: string | null = null;
    if (!selected) {
      for (const key of ownKeys(target)) {
        if (!(key in slots) && !reflectDeletePropertyPrimordial(target, key)) retire = true;
      }
    }
    for (const key of keys) {
      const descriptor = slots[key];
      const now = descriptorOf(target, key);
      if (sameDescriptor(now, descriptor)) continue;
      const restored =
        descriptor === undefined
          ? reflectDeletePropertyPrimordial(target, key)
          : reflectDefinePropertyPrimordial(target, key, descriptor);
      if (restored) continue;
      retire = true;
      // The attributes stay lost; the value may still go back alone (a sealed but writable slot).
      if (descriptor !== undefined && now !== undefined) {
        const valueOnly: PropertyDescriptor =
          'value' in descriptor
            ? { value: descriptor.value }
            : { get: descriptor.get, set: descriptor.set };
        setPrototype(valueOnly, null);
        reflectDefinePropertyPrimordial(target, key, valueOnly);
      }
      // Only ADR-0601 and ADR-0581 losses refuse another node in this shell line.
      if (!selected && key !== 'arch' && key !== 'platform') continue;
      identityLost = true;
      const after = descriptorOf(target, key);
      // A sealed `Error` keeps the hook's accessor; `captureStackHook` gave its value back.
      if (
        !sameValue(after, descriptor) &&
        !(key === 'prepareStackTrace' && isStackProjectionOf(after, descriptor?.value))
      )
        lostValue ??= lostValueCase(name, String(key), descriptor, after);
    }
    return { retire, lostValue, identityLost };
  };
}

/** What this process left, in words: why the slot's value cannot go back. */
function lostValueCase(
  name: string,
  key: string,
  before: PropertyDescriptor | undefined,
  after: PropertyDescriptor | undefined,
): string {
  const slot = `${name}.${key}`;
  if (before === undefined) return `${slot} added as a non-configurable property`;
  if (after === undefined) return `${slot} deleted while ${name} is not extensible`;
  if ('value' in after) return `${slot} changed and made read-only and non-configurable`;
  // V8 reads `stackTraceLimit` as data only: a getter, even one reading the old value, is a change.
  return `${slot} replaced by a non-configurable accessor`;
}

/** Same presence and value (or accessors), attributes aside. */
function sameValue(a: PropertyDescriptor | undefined, b: PropertyDescriptor | undefined) {
  if (a === undefined || b === undefined) return a === b;
  return is(a.value, b.value) && a.get === b.get && a.set === b.set;
}

/** The whole descriptor: value or accessors and every attribute. */
function sameDescriptor(a: PropertyDescriptor | undefined, b: PropertyDescriptor | undefined) {
  if (a === undefined || b === undefined) return a === b;
  return (
    is(a.value, b.value) &&
    a.get === b.get &&
    a.set === b.set &&
    a.writable === b.writable &&
    a.enumerable === b.enumerable &&
    a.configurable === b.configurable
  );
}
