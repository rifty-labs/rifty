/**
 * The realm's one owner of `Error.prepareStackTrace` (ADR-0581). A realm rifty
 * owns gets Node 24's default hook (`internal/bootstrap/realm`
 * `setupPrepareStackTrace`): a writable, non-enumerable data property holding
 * `ErrorPrepareStackTrace`, which V8 calls on a stack's first read, so the
 * header reads `name`/`message` then, and an error with the realm's
 * `kIsNodeError` reads `Name [CODE]: message`. A realm with the slot already
 * (Node's own: the in-process host) is left as it is.
 *
 * Once a `vm` offset script ran (ADR-0450) the slot becomes an accessor that
 * hands every hook projected CallSites; the ADR-0136 window reads and writes
 * the slot through {@link readPrepareStackTrace} / {@link writePrepareStackTrace}.
 *
 * A module whose source assigns `prepareStackTrace` installs the same accessor, so a
 * guest hook gets the frames of loader-compiled modules as Node's: a file name, no
 * `eval` ({@link nameModuleFrames}). The default text is not touched, so the fatal report must
 * know whose text it reads: {@link isHookText}.
 *
 * Realm-wide, not module-wide: a production realm can load two bundles with a
 * copy of this module each (kernel worker + node-entry); the first copy's owner
 * is published, frozen, under a registry symbol and every later copy delegates
 * to it. A guest can reach that object too: it holds nothing a guest cannot do
 * through `Error` and `vm` already (no caller-supplied projection, no setters).
 */
import { STACK_HOOK_OWNER, kIsNodeError } from '@riftydev/io/errors';
import {
  type ModuleFrames,
  SCHEME,
  encodeFilename,
  projectTrace,
  sourceURLOf,
} from '../builtins/vm/callsite-projection.ts';

type StackHook = (this: unknown, error: unknown, trace: unknown) => unknown;

/** How many of the last hook texts the owner keeps. */
const HOOK_TEXTS = 64;

interface StackHookOwner {
  readonly install: () => void;
  readonly format: (error: object, trace: readonly unknown[]) => string;
  readonly read: () => unknown;
  readonly write: (value: unknown) => void;
  readonly installProjection: () => boolean;
  readonly putBack: (value: unknown) => boolean;
  readonly nameModule: (url: string, frames: ModuleFrames, source: string) => void;
  readonly modules: (url: string) => ModuleFrames | undefined;
  readonly rememberHookText: (text: string) => void;
  readonly isHookText: (stack: string) => boolean;
}

const owner: StackHookOwner =
  (Reflect.get(globalThis, STACK_HOOK_OWNER) as StackHookOwner | undefined) ??
  publish(createOwner());

function publish(created: StackHookOwner): StackHookOwner {
  Object.freeze(created);
  Reflect.defineProperty(globalThis, STACK_HOOK_OWNER, {
    value: created,
    configurable: false,
    enumerable: false,
    writable: false,
  });
  return created;
}

/** Node's fallback where the slot holds no function (`prepareStackTraceCallback`). */
export function formatStackTrace(error: object, trace: readonly unknown[]): string {
  return owner.format(error, trace);
}

/** Before guest code in every realm rifty creates; idempotent, a realm with the slot keeps it. */
export function installRealmStackHook(): void {
  owner.install();
}

/** The hook as assigned (projection wrappers unwrapped). */
export function readPrepareStackTrace(): unknown {
  return owner.read();
}

/** Assign the hook (`undefined` clears it) without removing the accessor. */
export function writePrepareStackTrace(value: unknown): void {
  owner.write(value);
}

/**
 * (Re)install ADR-0450's accessor, keeping the hook the slot holds now; `false`
 * when `Error` refuses it (frozen). The realm default stays the value read back.
 */
export function installStackProjection(): boolean {
  return owner.installProjection();
}

/** Assigns `value` through this owner's accessor, when a sealed `Error` keeps it from being replaced; `false`: it did not take. */
export function putBackStackHook(value: unknown): boolean {
  return owner.putBack(value);
}

/**
 * The frames of code compiled under `sourceURLOf(name)`: V8 gives an eval script no file name. The
 * accessor comes with the first source that can assign a hook; a frozen `Error`, or a guest's own
 * accessor there, keeps V8's CallSites.
 */
export function nameModuleFrames(name: string, frames: ModuleFrames, source: string): void {
  owner.nameModule(sourceURLOf(name), frames, source);
}

/** The file of the module whose frames read `url`; undefined when not compiled. */
export function moduleFileOf(url: string): string | undefined {
  return owner.modules(url)?.file;
}

/**
 * How far line 1 columns of `filename`'s CJS factory frames sit right of the source (the fatal
 * report projects them back); undefined when not compiled.
 */
export function cjsLineOnePrefix(filename: string): number | undefined {
  return owner.modules(sourceURLOf(filename))?.lineOnePrefix;
}

/**
 * Whether a guest's hook wrote `stack` (one of the last {@link HOOK_TEXTS}): it holds the source's
 * places already. By the text, as the error may be a copy: a rejection's in the isolate, `structuredClone`.
 */
export function isHookText(stack: string): boolean {
  return owner.isHookText(stack);
}

/** `text` is a hook's text with more of its frames added. */
export function rememberHookText(text: string): void {
  owner.rememberHookText(text);
}

/**
 * For a name V8 drops (`sourceURL` admits no whitespace): an identity stack frames read back as it.
 * Here, not in `builtins/vm/`: the loader needs it in hosts composed without `vm`.
 */
export function spacedScriptSourceURL(filename: string): string | undefined {
  return installStackProjection() ? `${SCHEME}0/0/${encodeFilename(filename)}` : undefined;
}

function createOwner(): StackHookOwner {
  const ErrorCtor = Error as unknown as { prepareStackTrace?: unknown };
  const apply = Reflect.apply;
  const defineProperty = Reflect.defineProperty;
  const deleteProperty = Reflect.deleteProperty;
  const getOwnPropertyDescriptor = Reflect.getOwnPropertyDescriptor;
  const ErrorPrototypeToString = Error.prototype.toString;
  const ArrayPrototypeJoin = Array.prototype.join;
  // Captured: a guest's `WeakMap.prototype.set` must not reach a hooked `.stack` read.
  const WeakMapPrototypeGet = WeakMap.prototype.get;
  const WeakMapPrototypeHas = WeakMap.prototype.has;
  const WeakMapPrototypeSet = WeakMap.prototype.set;
  const MapPrototypeGet = Map.prototype.get;
  const MapPrototypeSet = Map.prototype.set;
  const RegExpPrototypeExec = RegExp.prototype.exec;
  const isFrozen = Object.isFrozen;
  /** `Error.prepareStackTrace = …`, `Error['prepareStackTrace'] = …`; a source that only reads the slot keeps Node's data property. */
  const ASSIGNS_HOOK = /prepareStackTrace['"`]?\s*\]?\s*(?:\?\?|\|\||&&)?=(?!=)/;

  /** By `sourceURL`: the last module compiled under it. */
  const moduleFrames = new Map<string, ModuleFrames>();
  const modules = (url: string) =>
    apply(MapPrototypeGet, moduleFrames, [url]) as ModuleFrames | undefined;

  /** The last texts of guest hooks, a ring: own elements, so no guest setter or iterator is met. */
  const hookTexts: string[] = [];
  let nextHookText = 0;
  const forgetHookTexts = () => {
    for (let i = 0; i < HOOK_TEXTS; i++)
      defineProperty(hookTexts, i, {
        __proto__: null,
        value: '',
        writable: true,
        configurable: true,
      } as PropertyDescriptor);
  };
  forgetHookTexts();
  const rememberHookText = (text: string) => {
    hookTexts[nextHookText] = text;
    nextHookText = (nextHookText + 1) % HOOK_TEXTS;
  };
  /** Set by the first offset script; only offset identities are projected. */
  let projecting = false;

  /** Node v24.16.0 `lib/internal/errors.js` `defaultPrepareStackTrace` over projected CallSites. */
  function defaultPrepareStackTrace(error: object, rawTrace: readonly unknown[]): string {
    const trace = (projecting ? projectTrace(rawTrace) : rawTrace) as readonly unknown[];
    let errorString: string;
    if (kIsNodeError in error) {
      const { name, code, message } = error as unknown as Record<string, unknown>;
      errorString = `${name} [${code}]: ${message}`;
    } else {
      errorString = apply(ErrorPrototypeToString, error, []) as string;
    }
    if (trace.length === 0) {
      return errorString;
    }
    return `${errorString}\n    at ${apply(ArrayPrototypeJoin, trace, ['\n    at '])}`;
  }

  // Node's `ErrorPrepareStackTrace`, strict, its source text included (`String(fn)`): Node's
  // `internalPrepareStackTrace` is the default without source maps (named gap, ADR-0581).
  const ErrorPrepareStackTrace = new Function(
    'internalPrepareStackTrace',
    "'use strict'; return function ErrorPrepareStackTrace(error, trace) {\n  return internalPrepareStackTrace(error, trace);\n}",
  )(defaultPrepareStackTrace) as StackHook;
  const defaultSlot: PropertyDescriptor = {
    __proto__: null,
    writable: true,
    enumerable: false,
    configurable: true,
    value: ErrorPrepareStackTrace,
  } as PropertyDescriptor;

  // --- ADR-0450: the accessor an offset script installs ---
  /** Unwrapped value the guest last assigned (`undefined`: the default). */
  let assigned: unknown;
  const wrapperOf = new WeakMap<object, StackHook>();
  const hookOf = new WeakMap<object, unknown>();

  const getPrepareStackTrace = (): unknown =>
    typeof assigned === 'function' ? wrapperFor(assigned as StackHook) : ErrorPrepareStackTrace;
  function setPrepareStackTrace(this: unknown, value: unknown): void {
    // As a data property: an heir (`class X extends Error`) gets its own, a frozen `Error` keeps its value.
    if (this !== ErrorCtor)
      defineProperty(this as object, 'prepareStackTrace', {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    else if (!isFrozen(ErrorCtor)) assigned = unwrap(value);
  }
  // Both halves: a guest may put its own setter over the getter.
  const isAccessorInstalled = (): boolean => {
    const slot = getOwnPropertyDescriptor(ErrorCtor, 'prepareStackTrace');
    return slot?.get === getPrepareStackTrace && slot.set === setPrepareStackTrace;
  };

  function unwrap(value: unknown): unknown {
    if (value === ErrorPrepareStackTrace) return undefined;
    if (typeof value === 'function' && apply(WeakMapPrototypeHas, hookOf, [value]))
      return apply(WeakMapPrototypeGet, hookOf, [value]);
    return value;
  }

  function wrapperFor(hook: StackHook): StackHook {
    let wrapper = apply(WeakMapPrototypeGet, wrapperOf, [hook]) as StackHook | undefined;
    if (!wrapper) {
      wrapper = function prepareStackTrace(this: unknown, error: unknown, trace: unknown) {
        const text = apply(hook, this, [error, projecting ? projectTrace(trace, modules) : trace]);
        if (typeof text === 'string') rememberHookText(text);
        return text;
      };
      apply(WeakMapPrototypeSet, wrapperOf, [hook, wrapper]);
      apply(WeakMapPrototypeSet, hookOf, [wrapper, hook]);
    }
    return wrapper;
  }

  function installProjection(): boolean {
    if (isAccessorInstalled()) return true;
    const current = unwrap(ErrorCtor.prepareStackTrace);
    const installed = defineProperty(ErrorCtor, 'prepareStackTrace', {
      configurable: true,
      enumerable: false,
      get: getPrepareStackTrace,
      set: setPrepareStackTrace,
    });
    if (!installed) return false;
    assigned = current;
    projecting = true;
    return true;
  }

  return {
    format: defaultPrepareStackTrace,
    install() {
      if (getOwnPropertyDescriptor(ErrorCtor, 'prepareStackTrace') !== undefined) return;
      // Node's key order: `captureStackTrace, prepareStackTrace, isError, stackTraceLimit`.
      const after = ['isError', 'stackTraceLimit']
        .map((key) => [key, getOwnPropertyDescriptor(ErrorCtor, key)] as const)
        .filter(([, d]) => d?.configurable === true);
      for (const [key] of after) deleteProperty(ErrorCtor, key);
      defineProperty(ErrorCtor, 'prepareStackTrace', defaultSlot);
      for (const [key, d] of after) defineProperty(ErrorCtor, key, d as PropertyDescriptor);
    },
    read: () => (isAccessorInstalled() ? assigned : ErrorCtor.prepareStackTrace),
    write(value) {
      if (isAccessorInstalled()) {
        assigned = value;
        return;
      }
      if (value === undefined) deleteProperty(ErrorCtor, 'prepareStackTrace');
      else ErrorCtor.prepareStackTrace = value;
    },
    installProjection,
    putBack(value) {
      if (!isAccessorInstalled()) {
        // Gone with its program: nothing reads that program's hook any more.
        assigned = undefined;
        forgetHookTexts();
        return false;
      }
      ErrorCtor.prepareStackTrace = value;
      return assigned === unwrap(value);
    },
    modules,
    rememberHookText,
    isHookText(stack) {
      for (let i = 0; i < HOOK_TEXTS; i++) if (stack !== '' && hookTexts[i] === stack) return true;
      return false;
    },
    nameModule(url, frames, source) {
      apply(MapPrototypeSet, moduleFrames, [url, frames]);
      if (!apply(RegExpPrototypeExec, ASSIGNS_HOOK, [source])) return;
      // A guest's own accessor sees the assignment, its read-only slot refuses it, as in Node.
      const slot = getOwnPropertyDescriptor(ErrorCtor, 'prepareStackTrace');
      if (slot === undefined || slot.writable === true) installProjection();
    },
  };
}
