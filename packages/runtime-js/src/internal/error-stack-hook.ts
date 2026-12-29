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
 * hands every hook projected CallSites. So does a module whose source assigns
 * `prepareStackTrace`: its hook reads the files of the modules (ADR-0638). The
 * default writes them projected by itself (ADR-0683).
 *
 * Realm-wide, not module-wide: a production realm can load two bundles with a
 * copy of this module each (kernel worker + node-entry); the first copy's owner
 * is published, frozen, under a registry symbol and every later copy delegates
 * to it. A guest can reach that object too: it holds nothing a guest cannot do
 * through `Error` and `vm` already (no caller-supplied projection, no setters).
 */
import { realmRecord } from '@riftydev/io';
import { STACK_HOOK_OWNER, kIsNodeError } from '@riftydev/io/errors';
import {
  type ModuleFiles,
  type ShiftedScripts,
  type SourceColumn,
  isSameNameURL,
  parseIdentity,
  projectTrace,
  sameNameURL,
  sourceColumn,
  sourceURLOf,
  traceText,
} from '../builtins/vm/callsite-projection.ts';
import { withoutNames } from './async-context-text.ts';

/** An error's text over its CallSites; `undefined`: the default's. */
export type StackFormat = (error: object, trace: readonly unknown[]) => string | undefined;
/** What a script ran: its text, or a way to it while the script lives. */
export type ScriptText = string | (() => string | undefined);
/** One compilation of a module: its closures hold this, the realm does not. */
export interface Compilation {
  readonly text: string | (() => string);
}
/** A place as V8 tells it, line and column from 1. */
export interface ScriptPlace {
  readonly url: string;
  readonly line: number;
  readonly column: number;
}
/** A place in a script's source. */
export interface ErrorPlace extends ScriptPlace {
  /** A module's file, an ES module's URL. */
  readonly name: string;
}
/** Set by the code of a `vm` context: whose it is, and the program's own hook under it. */
interface ContextHook {
  readonly context: WeakRef<object>;
  readonly under: unknown;
}
type StackHook = (this: unknown, error: unknown, trace: unknown) => unknown;

interface StackHookOwner {
  readonly install: () => void;
  readonly format: (error: object, trace: readonly unknown[]) => string;
  readonly read: () => unknown;
  readonly installProjection: () => boolean;
  readonly projecting: () => boolean;
  readonly projects: (slot: PropertyDescriptor | undefined, value: unknown) => boolean;
  /** The in-process host's own default, Node's, reads modules as rifty's does. */
  readonly projectHostHook: () => void;
  readonly capture: () => () => boolean;
  readonly noteContextHook: (context: object, hook: unknown) => void;
  /** Scripts whose columns a rewrite moved. */
  readonly shifted: ShiftedScripts;
  readonly modules: ModuleFiles;
  readonly texts: Map<string, ScriptText>;
  readonly placeOf: (error: object) => ScriptPlace | undefined;
  readonly sitesOf: (error: object) => readonly NodeJS.CallSite[] | undefined;
  readonly thrownPlaceOf: (error: object) => ScriptPlace | undefined;
  /** Whether the engine calls `Error.prepareStackTrace`: no other place gives a script's own name back. */
  readonly hooked: boolean;
  /** Undo a rewrite in the engine's message, which quotes the running text. */
  readonly messages: ((message: string) => string)[];
  readonly restoreMessage: (error: unknown) => void;
  /** An id no other context script of the realm has. */
  readonly scriptId: () => number;
  readonly formatWith: (format: StackFormat | undefined) => void;
}

const owner: StackHookOwner =
  (Reflect.get(realmRecord, STACK_HOOK_OWNER) as StackHookOwner | undefined) ??
  publish(createOwner());

function publish(created: StackHookOwner): StackHookOwner {
  Object.freeze(created);
  Reflect.defineProperty(realmRecord, STACK_HOOK_OWNER, {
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

/** Where the columns of the script `url` were in its source; none: there. */
function setColumns(url: string, column: SourceColumn | undefined): void {
  if (column === undefined) owner.shifted.delete(url);
  else owner.shifted.set(url, column);
}

/** From now on a message may quote what the async context rewrite put into a text. */
function noteRewrite(): void {
  const { messages } = owner;
  let i = 0;
  while (i < messages.length && messages[i] !== withoutNames) i++;
  messages[i] = withoutNames;
}

function columnsOf(shifts: readonly number[]): SourceColumn | undefined {
  if (shifts.length === 0) return undefined;
  const table = Int32Array.from(shifts);
  return (line, column) => sourceColumn(table, line, column);
}

export function setSourceColumn(url: string, column: SourceColumn | undefined): void {
  setColumns(url, column);
  if (column === undefined) return;
  noteRewrite();
  // A guest's own hook (source-map-support) reads the columns too.
  projectGuestHook();
}

/** `url` was compiled from a rewrite that moved these columns (none: the source's own). */
export function setColumnShifts(url: string, shifts: readonly number[]): void {
  setSourceColumn(url, columnsOf(shifts));
}

const COMMENT = String.raw`\/\*(?:[^*]|\*(?!\/)){0,1000}\*\/|\/\/.{0,1000}[\n\r\u2028\u2029]`;
/** `Error.prepareStackTrace = …`, `Error['prepareStackTrace'] ??= …`; comments may stand between. */
const ASSIGNS_HOOK = new RegExp(
  String.raw`[.'"\x60](?:\s|${COMMENT})*prepareStackTrace(?:['"\x60\])\s]|${COMMENT})*(?:\?\?|\|\||&&)?=(?![=>])`,
);

/**
 * A guest's own accessor sees the assignment, its read-only slot refuses it, as in Node: `false`, its
 * hook reads V8's CallSites.
 */
export function projectGuestHook(): boolean {
  const slot = Reflect.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
  if (slot === undefined || slot.writable === true) return owner.installProjection();
  return owner.projecting();
}

/**
 * The loader compiled the module `file` under this `sourceURL` from a rewrite that moved these
 * columns, behind `prefix` characters on line 1. V8 gives such code no file name, the text's columns
 * and `eval` for a function with no name (ADR-0683).
 */
export function setModuleFrames(
  url: string,
  file: string,
  source: string,
  prefix: number,
  shifts: readonly number[],
): void {
  const table: number[] = [];
  // The head reads as the source's start, whatever stands there.
  if (prefix > 0) table.push(1, prefix + 1, prefix);
  for (let i = 0; i < shifts.length; i += 3) {
    const line = shifts[i] as number;
    const behind = line === 1 ? prefix : 0;
    table.push(line, (shifts[i + 1] as number) + behind, (shifts[i + 2] as number) + behind);
  }
  setColumns(url, columnsOf(table));
  owner.modules.set(url, file);
  owner.projectHostHook();
  if (shifts.length > 0) noteRewrite();
  if (shifts.length > 0 || (source.includes('prepareStackTrace') && ASSIGNS_HOOK.test(source)))
    projectGuestHook();
}

/** `url` is a `vm` script of the realm's own global, which runs `source`: an identity tells its file by itself. */
export function setScriptFrames(url: string, source: string, shifts: readonly number[]): void {
  if (parseIdentity(url) === undefined) setModuleFrames(url, url, source, 0, shifts);
  else setColumnShifts(url, shifts);
}

/** The text of the script named `url`; none: it is gone. */
export function setScriptText(url: string, text: ScriptText | undefined): void {
  if (text === undefined) owner.texts.delete(url);
  else owner.texts.set(url, text);
}

/** The text the script named `url` ran. */
export function scriptText(url: string): string | undefined {
  const known = owner.texts.get(url);
  return typeof known === 'function' ? known() : known;
}

/**
 * The `sourceURL` of a script about to run `text` as `url`: V8 tells a frame's script by that name
 * alone, so while another text has it this one gets its own, which the projection reads back.
 */
export function ownScriptURL(url: string, text?: string): string {
  const known = owner.texts.get(url);
  return known === undefined || known === text ? url : sameNameURL(url, owner.scriptId());
}

const noText = (): undefined => undefined;
/** Characters of text kept for the scripts below; each counts as 200 more. */
const ENDLESS_TEXTS = 1 << 24;
const endless = new Map<string, number>();
let endlessSize = 0;
/** Of these a text whose name another had: that name and its own. */
const renamed = new Map<string, readonly [string, string]>();

/**
 * {@link ownScriptURL} of a script {@link setEndlessText} keeps: a text run again is not compiled again.
 * The name itself where a guest's hook would show the minted one.
 */
export function endlessScriptURL(url: string, text: string): string {
  const own = ownScriptURL(url, text);
  if (own === url || !projectGuestHook()) return url;
  const known = renamed.get(text);
  if (known?.[0] === url) return known[1];
  // The key is the string `texts` holds from now on, not an equal one it held.
  renamed.delete(text);
  renamed.set(text, [url, own]);
  return own;
}

/**
 * As {@link setScriptText}, of a script the realm's own global ran: no scope of it can hold a thing, so
 * nothing tells when its last closure ends. The newest texts are kept, of the others none is quoted.
 */
export function setEndlessText(url: string, text: string): void {
  if (!owner.hooked || owner.texts.get(url) === text) return;
  setScriptText(url, text);
  endlessSize += text.length + 200 - (endless.get(url) ?? 0);
  endless.delete(url);
  endless.set(url, text.length + 200);
  for (const [old, size] of endless) {
    if (endlessSize <= ENDLESS_TEXTS) return;
    endless.delete(old);
    endlessSize -= size;
    const text = owner.texts.get(old);
    if (typeof text === 'string' && renamed.get(text)?.[1] === old) renamed.delete(text);
    // Nothing else drops a minted name's columns.
    if (isSameNameURL(old)) setColumns(old, undefined);
    // A name of the program's stays taken: another text under it is another script.
    setScriptText(old, isSameNameURL(old) ? undefined : noText);
  }
}

const ended = new FinalizationRegistry<string>((url) => {
  setColumns(url, undefined);
  owner.modules.delete(url);
  owner.texts.delete(url);
});

/** What the realm knows of the module compiled as `url` ends with the module's last closure. */
export function setCompilation(url: string, compilation: Compilation): void {
  if (!owner.hooked) return;
  const held = new WeakRef(compilation);
  setScriptText(url, () => {
    const text = held.deref()?.text;
    return typeof text === 'function' ? text() : text;
  });
  ended.register(compilation, url);
}

/**
 * Around the text of a function that makes a module's: called with its {@link Compilation}, gives that
 * function. V8 keeps a context with a captured name for every closure made inside.
 */
export const HOLDS_COMPILATION = ['(function($rvheld){()=>$rvheld;return', '})'] as const;

const sourceColumnOf = (url: string, line: number, column: number): number =>
  owner.shifted.get(url)?.(line, column) ?? column;

/** The module's file and the source's column of a place V8 names by the script; none: no module's. */
export function modulePlace(
  url: string,
  line: number,
  column: number,
): { readonly file: string; readonly column: number } | undefined {
  const file = owner.modules.get(url);
  if (file === undefined) return undefined;
  return { file, column: sourceColumnOf(url, line, column) };
}

/** V8's `getErrorSourcePositions`: the first frame of `error`, whose stack nothing has read. */
export function errorPlace(error: object): ErrorPlace | undefined {
  const place = owner.placeOf(error);
  if (place === undefined) return undefined;
  const { url, line, column } = place;
  // V8 counts a script's `columnOffset` in, on its first line, for the text it does not move.
  const offset = line === 1 ? (parseIdentity(url)?.columnOffset ?? 0) : 0;
  const own = modulePlace(url, line, column);
  return {
    url,
    line,
    name: own?.file ?? url,
    column: (own?.column ?? sourceColumnOf(url, line, column)) + offset,
  };
}

/**
 * The frames of `error`, whose stack nothing has read, by their own files and positions; none where the
 * engine or a frozen `Error` tells none.
 */
export function errorSites(error: object): readonly NodeJS.CallSite[] | undefined {
  return owner.sitesOf(error);
}

/**
 * As V8 names it, the first frame of a program's `error`, which keeps its `stack`; none where that was
 * read before or is a hook's of the program's.
 */
export function thrownPlace(error: object): ScriptPlace | undefined {
  return owner.thrownPlaceOf(error);
}

/**
 * Holds the slot's hook; the call gives it back to an accessor `Object.seal(Error)` made permanent.
 * `false`: `Error` is frozen, another hook stays.
 */
export function captureStackHook(): () => boolean {
  return owner.capture();
}

/** `slot` is the owner's accessor, or holds its wrapper (`projectHostHook`), and stands for `value`. */
export function isStackProjectionOf(slot: PropertyDescriptor | undefined, value: unknown): boolean {
  return owner.projects(slot, value);
}

/** The hook as assigned (projection wrappers unwrapped). */
export function readPrepareStackTrace(): unknown {
  return owner.read();
}

/**
 * (Re)install ADR-0450's accessor, keeping the hook the slot holds now; `false`
 * when `Error` refuses it (frozen). The realm default stays the value read back.
 */
export function installStackProjection(): boolean {
  return owner.installProjection();
}

/** Every message the engine makes from now on is read back by `original` too. */
export function addMessageRewrite(original: (message: string) => string): void {
  owner.messages.push(original);
}

/** The engine quotes the running text in `error`'s message: quote the source's. */
export function restoreMessage(error: unknown): void {
  owner.restoreMessage(error);
}

export const nextScriptId = (): number => owner.scriptId();

/** `node -e`'s text, compiled from a rewrite that moved these columns: its `sourceURL`. */
export function nameEvalScript(name: string, source: string, shifts: readonly number[]): string {
  const url = ownScriptURL(sourceURLOf(name), source);
  setModuleFrames(url, name, source, 0, shifts);
  setEndlessText(url, source);
  return url;
}

/** The code of the `vm` context is about to give `hook` to `Error.prepareStackTrace`. */
export function noteContextHook(context: object, hook: unknown): unknown {
  owner.noteContextHook(context, hook);
  return hook;
}

/** Node's function of that name: the default text is `format`'s, over the projected trace (source maps). */
export function setInternalPrepareStackTrace(format: StackFormat | undefined): void {
  owner.formatWith(format);
}

function createOwner(): StackHookOwner {
  const ErrorCtor = Error as unknown as { prepareStackTrace?: unknown };
  const { hasOwn, isFrozen } = Object;
  const defineProperty = Reflect.defineProperty;
  const deleteProperty = Reflect.deleteProperty;
  const getOwnPropertyDescriptor = Reflect.getOwnPropertyDescriptor;
  const ErrorPrototypeToString = Error.prototype.toString;
  // Captured: a guest's `WeakMap.prototype.set` must not reach a hooked `.stack` read.
  const WeakMapPrototypeGet = WeakMap.prototype.get;
  const WeakMapPrototypeHas = WeakMap.prototype.has;
  const WeakMapPrototypeSet = WeakMap.prototype.set;
  const { WeakRef } = globalThis;
  const { apply } = Reflect;
  const WeakMapPrototypeDelete = WeakMap.prototype.delete;
  const WeakRefPrototypeDeref = WeakRef.prototype.deref;
  const { isArray } = Array;
  const StringPrototypeEndsWith = String.prototype.endsWith;
  const StringPrototypeSlice = String.prototype.slice;
  /** V8's accessor, one for all errors; an older V8 (Chromium 108) shows a value. */
  const nativeStack = getOwnPropertyDescriptor(new Error(), 'stack');

  const shifted: ShiftedScripts = new Map();
  const modules: ModuleFiles = new Map();
  const texts = new Map<string, ScriptText>();
  const messages: ((message: string) => string)[] = [];
  const hostHook: unknown = getOwnPropertyDescriptor(ErrorCtor, 'prepareStackTrace')?.value;
  let lastScript = 0;

  function restoreMessage(error: unknown): void {
    if (messages.length === 0 || typeof error !== 'object' || error === null) return;
    const message = getOwnPropertyDescriptor(error, 'message');
    // An accessor's descriptor would read a guest's `Object.prototype.value`.
    if (message === undefined || !hasOwn(message, 'value') || typeof message.value !== 'string')
      return;
    let value: string = message.value;
    for (let i = 0; i < messages.length; i++) value = messages[i]?.(value) ?? value;
    if (value !== message.value)
      defineProperty(error, 'message', { __proto__: null, value } as PropertyDescriptor);
  }

  /** `setInternalPrepareStackTrace`'s; undefined: Node's default. */
  let mapped: StackFormat | undefined;

  /** Node v24.16.0 `lib/internal/errors.js` `defaultPrepareStackTrace` with `projectTrace`'s frames. */
  function defaultPrepareStackTrace(error: object, rawTrace: readonly unknown[]): string {
    restoreMessage(error);
    let trace = rawTrace;
    if (mapped !== undefined) {
      trace = projectTrace(rawTrace, shifted, modules) as readonly unknown[];
      const text = mapped(error, trace);
      if (text !== undefined) return text;
    }
    let errorString: string;
    if (kIsNodeError in error) {
      const { name, code, message } = error as unknown as Record<string, unknown>;
      errorString = `${name} [${code}]: ${message}`;
    } else {
      errorString = apply(ErrorPrototypeToString, error, []) as string;
    }
    return errorString + traceText(trace, shifted, modules);
  }

  // Node's `ErrorPrepareStackTrace`, strict, its source text included (`String(fn)`).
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

  /** `write`: what the error keeps as its `stack`; without it, nothing. */
  function sitesOf(
    error: object,
    write?: StackHookOwner['format'],
  ): readonly NodeJS.CallSite[] | undefined {
    const slot = getOwnPropertyDescriptor(ErrorCtor, 'prepareStackTrace');
    let sites: readonly NodeJS.CallSite[] | undefined;
    // V8's own CallSite: the text is the running one's, line for line the source's.
    const take: StackHook = (read, trace) => {
      sites = trace as readonly NodeJS.CallSite[];
      return write?.(read as object, trace as readonly unknown[]);
    };
    if (!defineProperty(ErrorCtor, 'prepareStackTrace', { ...defaultSlot, value: take }))
      return undefined;
    try {
      void (error as Error).stack;
    } finally {
      if (slot === undefined) deleteProperty(ErrorCtor, 'prepareStackTrace');
      else defineProperty(ErrorCtor, 'prepareStackTrace', slot);
    }
    return sites;
  }

  function placeOf(error: object, write?: StackHookOwner['format']): ScriptPlace | undefined {
    const site = sitesOf(error, write)?.[0];
    const url = site?.getScriptNameOrSourceURL();
    const line = site?.getLineNumber();
    const column = site?.getColumnNumber();
    return url && line && column ? { url, line, column } : undefined;
  }

  // --- ADR-0450: the accessor an offset script installs ---
  /** Unwrapped value the guest last assigned (`undefined`: the default). */
  let assigned: unknown;
  /**
   * Ahead of it while it lives: a `vm` context's. In Node that one is on the context's own `Error` and goes with it; one
   * `Error` serves all here, so it holds the hook weakly and the context holds it.
   */
  let ofContext: WeakRef<object> | undefined;
  const contextHooks = new WeakMap<object, ContextHook>();
  const heldByContext = new WeakMap<object, object>();
  /** What a context's code is about to assign. */
  let noted: { context: WeakRef<object>; hook: WeakRef<object> } | undefined;
  const live = (ref: WeakRef<object> | undefined): object | undefined =>
    ref && (apply(WeakRefPrototypeDeref, ref, []) as object | undefined);
  const current = (): unknown => live(ofContext) ?? assigned;

  function assign(value: unknown): void {
    const by =
      value !== undefined && live(noted?.hook) === value ? live(noted?.context) : undefined;
    noted = undefined;
    const hook = unwrap(value);
    ofContext = undefined;
    if (typeof hook !== 'function') {
      assigned = hook;
      return;
    }
    // Read from the slot before: somebody puts back what was there.
    const back = hook !== value;
    let entry = back
      ? (apply(WeakMapPrototypeGet, contextHooks, [hook]) as ContextHook | undefined)
      : undefined;
    if (back && entry) assigned = entry.under;
    else if (!back && by) {
      entry = { context: new WeakRef(by), under: assigned };
      apply(WeakMapPrototypeSet, contextHooks, [hook, entry]);
    } else {
      apply(WeakMapPrototypeDelete, contextHooks, [hook]);
      assigned = hook;
      return;
    }
    const context = live(entry.context);
    if (context) apply(WeakMapPrototypeSet, heldByContext, [context, hook]);
    ofContext = new WeakRef(hook);
  }
  const wrapperOf = new WeakMap<object, StackHook>();
  const hookOf = new WeakMap<object, unknown>();

  const getPrepareStackTrace = (): unknown => {
    const hook = current();
    return typeof hook === 'function' ? wrapperFor(hook as StackHook) : ErrorPrepareStackTrace;
  };
  function setPrepareStackTrace(this: unknown, value: unknown): void {
    // As strict code in Node, for an heir too; a setter cannot see that its caller is sloppy (Node: ignored).
    if (isFrozen(ErrorCtor))
      throw new TypeError(
        "Cannot assign to read only property 'prepareStackTrace' of function 'function Error() { [native code] }'",
      );
    if (this === ErrorCtor) {
      assign(value);
      return;
    }
    // `class Own extends Error`: `Own.prepareStackTrace = …` is a property of its own.
    noted = undefined;
    const own = defineProperty(this as object, 'prepareStackTrace', {
      __proto__: null,
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
    if (!own)
      throw new TypeError('Cannot add property prepareStackTrace, object is not extensible');
  }
  const isProjection = (slot: PropertyDescriptor | undefined): boolean =>
    slot?.get === getPrepareStackTrace && slot.set === setPrepareStackTrace;
  const isAccessorInstalled = (): boolean =>
    isProjection(getOwnPropertyDescriptor(ErrorCtor, 'prepareStackTrace'));

  function unwrap(value: unknown): unknown {
    if (value === ErrorPrepareStackTrace) return undefined;
    if (typeof value === 'function' && apply(WeakMapPrototypeHas, hookOf, [value]))
      return apply(WeakMapPrototypeGet, hookOf, [value]);
    return value;
  }

  /**
   * While its hook runs V8 answers `error.stack` with the default text, over frames of its own: they
   * become the projected ones. V8 writes the header at the first read, so the text is taken there: till
   * then a getter stands in for V8's. An error that takes none (frozen, or an engine that shows
   * `stack` as a value) is read before the hook.
   */
  function callHook(hook: StackHook, self: unknown, error: object, trace: readonly unknown[]) {
    let raw = '';
    try {
      // Before `projectTrace`, which gives a module's CallSites other methods.
      for (let i = 0; i < trace.length; i++) raw += `\n    at ${trace[i]}`;
    } catch {
      // A trace the program made up.
      raw = '';
    }
    const sites = projectTrace(trace, shifted, modules) as readonly unknown[];
    const frames = raw && traceText(sites, shifted, modules);
    if (frames === raw) return apply(hook, self, [error, sites]);

    const own = getOwnPropertyDescriptor(error, 'stack');
    const { get = nativeStack?.get, set = nativeStack?.set } = own ?? {};
    const read = (from: unknown): unknown =>
      get ? apply(get, from, []) : Reflect.get(error, 'stack');
    const write = (to: unknown, value: unknown): unknown =>
      set ? apply(set, to, [value]) : Reflect.set(error, 'stack', value);
    const project = (from: unknown): unknown => {
      const text = read(from);
      if (typeof text !== 'string' || !apply(StringPrototypeEndsWith, text, [raw])) return text;
      write(error, apply(StringPrototypeSlice, text, [0, text.length - raw.length]) + frames);
      return read(from);
    };
    const lent = {
      __proto__: null,
      get(this: unknown) {
        giveBack();
        return project(this);
      },
      set(this: unknown, value: unknown) {
        giveBack();
        write(this, value);
      },
      enumerable: own?.enumerable === true,
      configurable: true,
    } as PropertyDescriptor;
    const giveBack = (): void => {
      if (getOwnPropertyDescriptor(error, 'stack')?.get === lent.get)
        defineProperty(error, 'stack', {
          __proto__: null,
          get: own?.get,
          set: own?.set,
        } as PropertyDescriptor);
    };
    if (!own?.get || !defineProperty(error, 'stack', lent)) {
      project(error);
      return apply(hook, self, [error, sites]);
    }
    try {
      return apply(hook, self, [error, sites]);
    } finally {
      giveBack();
    }
  }

  function wrapperFor(hook: StackHook): StackHook {
    let wrapper = apply(WeakMapPrototypeGet, wrapperOf, [hook]) as StackHook | undefined;
    if (!wrapper) {
      wrapper = function prepareStackTrace(this: unknown, error: unknown, trace: unknown) {
        if (mapped !== undefined && hook === hostHook)
          return defaultPrepareStackTrace(error as object, trace as readonly unknown[]);
        restoreMessage(error);
        // The modules' files, the source's positions.
        return isArray(trace)
          ? callHook(hook, this, error as object, trace)
          : apply(hook, this, [error, trace]);
      };
      apply(WeakMapPrototypeSet, wrapperOf, [hook, wrapper]);
      apply(WeakMapPrototypeSet, hookOf, [wrapper, hook]);
    }
    return wrapper;
  }

  return {
    shifted,
    modules,
    texts,
    placeOf: (error) => placeOf(error),
    sitesOf: (error) =>
      projectTrace(sitesOf(error), shifted, modules) as readonly NodeJS.CallSite[] | undefined,
    thrownPlaceOf: (error) =>
      (isAccessorInstalled() ? current() : unwrap(ErrorCtor.prepareStackTrace)) === undefined
        ? placeOf(error, defaultPrepareStackTrace)
        : undefined,
    hooked: sitesOf(new Error()) !== undefined,
    messages,
    restoreMessage,
    scriptId: () => ++lastScript,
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
    formatWith(format) {
      mapped = format;
    },
    projects: (slot, value) =>
      isProjection(slot)
        ? unwrap(value) === current()
        : slot !== undefined && slot.value !== value && unwrap(slot.value) === value,
    projectHostHook() {
      if (typeof hostHook !== 'function') return;
      if (getOwnPropertyDescriptor(ErrorCtor, 'prepareStackTrace')?.value === hostHook)
        defineProperty(ErrorCtor, 'prepareStackTrace', {
          __proto__: null,
          value: wrapperFor(hostHook as StackHook),
        } as PropertyDescriptor);
    },
    capture() {
      const slot = getOwnPropertyDescriptor(ErrorCtor, 'prepareStackTrace');
      const held = isProjection(slot) ? assigned : unwrap(slot?.value);
      const heldOfContext = isProjection(slot) ? ofContext : undefined;
      return () => {
        if (assigned === held && ofContext === heldOfContext) return true;
        // Read-only in Node: the value stays.
        if (isAccessorInstalled() && isFrozen(ErrorCtor)) return false;
        assigned = held;
        ofContext = heldOfContext;
        return true;
      };
    },
    noteContextHook(context, hook) {
      noted =
        typeof hook === 'function'
          ? { context: new WeakRef(context), hook: new WeakRef(hook) }
          : undefined;
    },
    read: () => (isAccessorInstalled() ? current() : ErrorCtor.prepareStackTrace),
    projecting: isAccessorInstalled,
    installProjection() {
      if (isAccessorInstalled()) return true;
      const before = ErrorCtor.prepareStackTrace;
      const installed = defineProperty(ErrorCtor, 'prepareStackTrace', {
        __proto__: null,
        configurable: true,
        enumerable: false,
        get: getPrepareStackTrace,
        set: setPrepareStackTrace,
      } as PropertyDescriptor);
      if (!installed) return false;
      assign(before);
      return true;
    },
  };
}
