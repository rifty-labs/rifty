import { inFlightIo } from '../builtins/fs-io-submitted.ts';
import { undispatchedRethrowSlot } from '../builtins/process-lifecycle-events.ts';
import { readRuntimeGlobal } from './worker-globals.ts';

const realm = globalThis;
const ownKeys = Reflect.ownKeys;
const getPrototype = Reflect.getPrototypeOf;
const setPrototype = Reflect.setPrototypeOf;
const is = Object.is;
const reflectDefinePropertyPrimordial = Reflect.defineProperty;
const reflectDeletePropertyPrimordial = Reflect.deleteProperty;
const reflectGetOwnPropertyDescriptorPrimordial = Reflect.getOwnPropertyDescriptor;
const reflectIsExtensiblePrimordial = Reflect.isExtensible;

// Node v24 lib/internal/process/execution.js runScriptInContext: the globals `[eval]` defines.
export const NODE_EVAL_CJS_BINDINGS = [
  'require',
  'module',
  'exports',
  '__filename',
  '__dirname',
] as const;
const ErrorPrimordial = Error;

/**
 * A host running Node processes in place in a reused realm opens this before
 * guest code: rifty's console `require` mirror is hidden (a Node process has no
 * global `require`). Eval bindings, Error stack slots (ADR-0581) and the supplied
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
  readonly retire: boolean;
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
  const consoleRequire = readRuntimeGlobal('require');
  const mirror = reflectGetOwnPropertyDescriptorPrimordial(realm, 'require');
  const hidden =
    consoleRequire !== null &&
    mirror?.value === consoleRequire &&
    reflectDeletePropertyPrimordial(realm, 'require');
  const prior = evaluates
    ? NODE_EVAL_CJS_BINDINGS.map(
        (key) => [key, reflectGetOwnPropertyDescriptorPrimordial(realm, key)] as const,
      )
    : [];
  const restoreErrors = captureSlots(ErrorPrimordial, 'Error', [
    'prepareStackTrace',
    'stackTraceLimit',
  ]);
  const restoreIdentity = process && captureNodeProcessIdentity(process);
  const errorExtensible = reflectIsExtensiblePrimordial(ErrorPrimordial);
  return () => {
    let unrestored: string | null = null;
    const errors = restoreErrors();
    const identity = restoreIdentity?.();
    const retire =
      errors.retire ||
      identity?.retire === true ||
      (errorExtensible && !reflectIsExtensiblePrimordial(ErrorPrimordial));
    const lostValue = errors.lostValue ?? identity?.lostValue ?? null;
    for (const [key, descriptor] of prior) {
      const restored =
        descriptor === undefined
          ? reflectDeletePropertyPrimordial(realm, key)
          : reflectDefinePropertyPrimordial(realm, key, descriptor);
      if (!restored) unrestored ??= key;
    }
    if (
      hidden &&
      mirror !== undefined &&
      reflectGetOwnPropertyDescriptorPrimordial(realm, 'require') === undefined &&
      !reflectDefinePropertyPrimordial(realm, 'require', mirror)
    )
      unrestored ??= 'require';
    return { unrestored, retire, lostValue };
  };
}

/** runBin shares these slots but keeps its console require and Error lifetime. */
export function captureNodeProcessIdentity(process: object) {
  // Install the locked slots first needed on process exit or an uncaught error.
  inFlightIo();
  undispatchedRethrowSlot();
  const restore = captureSlots(process, 'process');
  const prototype = getPrototype(process);
  const chdir = reflectGetOwnPropertyDescriptorPrimordial(process, 'chdir')?.value;
  const chdirPrototype = typeof chdir === 'function' ? getPrototype(chdir) : undefined;
  const extensible = reflectIsExtensiblePrimordial(process);
  // Configurable globals stay shared. A configurable → locked transition
  // always differs, so only already locked slots need a before image.
  const locked: Record<PropertyKey, PropertyDescriptor> = Object.create(null);
  for (const key of ownKeys(realm)) {
    const d = reflectGetOwnPropertyDescriptorPrimordial(realm, key);
    if (d?.configurable === false) locked[key] = d;
  }
  return () => {
    const result = restore();
    if (!setPrototype(process, prototype)) result.retire = true;
    if (chdirPrototype !== undefined && !setPrototype(chdir, chdirPrototype)) result.retire = true;
    if (extensible && !reflectIsExtensiblePrimordial(process)) result.retire = true;
    for (const key of ownKeys(realm)) {
      const d = reflectGetOwnPropertyDescriptorPrimordial(realm, key);
      if (d?.configurable === false && !sameDescriptor(d, locked[key])) {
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
  for (const key of keys) slots[key] = reflectGetOwnPropertyDescriptorPrimordial(target, key);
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
      const now = reflectGetOwnPropertyDescriptorPrimordial(target, key);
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
        reflectDefinePropertyPrimordial(target, key, valueOnly);
      }
      // Only ADR-0601 and ADR-0581 losses refuse another node in this shell line.
      if (!selected && key !== 'arch' && key !== 'platform') continue;
      identityLost = true;
      const after = reflectGetOwnPropertyDescriptorPrimordial(target, key);
      if (!sameValue(after, descriptor))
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
