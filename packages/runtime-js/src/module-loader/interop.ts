import { NotImplementedError, fileGetters, primordials } from '@riftydev/io';
import { markModuleNamespace } from '@riftydev/io/internal';
import type { ModuleRecord } from './registry.ts';

// Kept from the guest: a builtin's names are read with no replaceable intrinsic.
const { ObjectGetOwnPropertyDescriptor: getOwnPropertyDescriptor } = primordials as unknown as {
  ObjectGetOwnPropertyDescriptor: typeof Object.getOwnPropertyDescriptor;
};

interface PrimedCjsNamespaceState {
  outer: unknown;
  hydrated: boolean;
  namedValues: Map<string, unknown>;
  /** {@link LateValues}'s. */
  late?: Map<string, unknown>;
}

const primedCjsNamespaces = new WeakMap<Record<string, unknown>, PrimedCjsNamespaceState>();

/**
 * `namedValues` of a namespace with a name read at its use: `late` holds a getter that loads a file, or
 * the rifty gap (ADR-0621) a read threw: that name never yields a value. Only such a namespace has one:
 * every other name's read costs what it did.
 */
class LateValues extends Map<string, unknown> {
  constructor(
    values: Map<string, unknown>,
    private readonly late: Map<string, unknown>,
    private readonly outer: unknown,
  ) {
    super(values);
  }

  override get(name: string): unknown {
    // Keyed by name: the guest's value is never inspected.
    if (!this.late.has(name)) return super.get(name);
    const late = this.late.get(name);
    if (isFileGetter(late)) return late();
    // Read again so the error names this use site; a read that no longer throws yields no value.
    void (this.outer as Record<string, unknown>)[name];
    throw late;
  }
}

/** The first one swaps `namedValues`: a read later in the same loop (a cycle) meets it too. */
function readLate(state: PrimedCjsNamespaceState, name: string, what: unknown): void {
  if (state.late === undefined) {
    state.late = new Map();
    state.namedValues = new LateValues(state.namedValues, state.late, state.outer);
  }
  state.late.set(name, what);
}

const isFileGetter = (value: unknown): value is () => unknown => fileGetters.has(value as object);
/** The getter of a builtin's name, if its read loads a file. */
const fileGetter = (outer: unknown, name: string) => {
  const get = getOwnPropertyDescriptor(outer as object, name)?.get;
  return isFileGetter(get) ? get : undefined;
};

/** io's `NotImplementedError`: Node would have given a value. A throwing class check is not one. */
export function isGap(error: unknown): boolean {
  try {
    return error instanceof NotImplementedError;
  } catch {
    return false;
  }
}

/**
 * Allocate the namespace identity needed during ESM instantiation without
 * executing the non-ESM module. Default/marker read undefined until hydration.
 */
export function primeCjsNamespace(
  kind: ModuleRecord['kind'],
  staticNames: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const namespace: Record<string, unknown> = markModuleNamespace(Object.create(null));
  const state: PrimedCjsNamespaceState = {
    outer: undefined,
    hydrated: false,
    namedValues: new Map(),
  };
  primedCjsNamespaces.set(namespace, state);
  Object.defineProperty(namespace, Symbol.toStringTag, { value: 'Module' });
  defineGetter(namespace, 'default', () => state.outer);
  if (kind === 'cjs') defineGetter(namespace, 'module.exports', () => state.outer);
  addStaticNames(namespace, state, kind, staticNames);
  return namespace;
}

/**
 * Return the ESM view of one non-ESM execution record (`primed`: the file's own). `default` is the
 * exact outer; file CJS also gets Node 23+'s `module.exports` marker (native
 * builtins do not). Named values snapshot when the namespace materialises.
 */
export function cjsNamespaceFor(
  record: ModuleRecord,
  primed?: Record<string, unknown>,
  staticNames: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  if (record.cjsNamespace) return record.cjsNamespace;

  const outer = record.exports;
  const namespace = primed ?? primeCjsNamespace(record.kind, staticNames);
  const state = primedCjsNamespaces.get(namespace);
  if (!state) throw new Error(`Invalid primed CJS namespace: ${record.id}`);
  if (state.hydrated) {
    if (record.state === 'loaded') record.cjsNamespace = namespace;
    return namespace;
  }
  addStaticNames(namespace, state, record.kind, staticNames);
  state.outer = outer;

  for (const name of state.namedValues.keys()) {
    let value: unknown;
    // Node's snapshot takes own properties alone, and asking `null` for one is its TypeError.
    const own = record.kind === 'builtin' || Object.hasOwn(outer as object, name);
    try {
      const get = record.kind === 'builtin' && fileGetter(outer, name);
      if (get) readLate(state, name, get);
      else if (own) value = (outer as Record<string, unknown>)[name];
    } catch (error) {
      // Node's snapshot turns a throwing file CJS getter into `undefined`. A builtin, or a gap of
      // rifty's (Node would give a value), never yields one.
      if (record.kind === 'builtin' || isGap(error)) readLate(state, name, error);
    }
    state.namedValues.set(name, value);
  }

  Object.preventExtensions(namespace);
  state.hydrated = true;
  if (record.state === 'loaded') record.cjsNamespace = namespace;
  return namespace;
}

/**
 * Node `syncBuiltinESMExports` for one builtin's namespace: each named export takes its object's
 * current own value (`undefined` once deleted); names stay those the namespace was linked with.
 */
export function syncBuiltinNamespace(namespace: Record<string, unknown>): void {
  const state = primedCjsNamespaces.get(namespace);
  if (!state?.hydrated) return;
  const outer = state.outer as Record<string, unknown>;
  for (const name of state.namedValues.keys()) {
    try {
      const get = fileGetter(outer, name);
      if (get) {
        // Its own again (a mock taken off).
        readLate(state, name, get);
        continue;
      }
      state.namedValues.set(name, Object.hasOwn(outer, name) ? outer[name] : undefined);
      state.late?.delete(name);
    } catch (error) {
      // A guest getter's throw is Node's; a gap of rifty's keeps the earlier outcome.
      if (!isGap(error)) throw error;
    }
  }
}

function addStaticNames(
  namespace: Record<string, unknown>,
  state: PrimedCjsNamespaceState,
  kind: ModuleRecord['kind'],
  names: ReadonlySet<string>,
): void {
  for (const name of names) {
    if (name === 'default' || (kind === 'cjs' && name === 'module.exports')) continue;
    if (state.namedValues.has(name)) continue;
    state.namedValues.set(name, undefined);
    defineGetter(namespace, name, () => state.namedValues.get(name));
  }
}

function defineGetter(target: Record<string, unknown>, key: string, get: () => unknown): void {
  Object.defineProperty(target, key, { enumerable: true, get });
}
