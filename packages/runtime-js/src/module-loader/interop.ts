import { NotImplementedError } from '@riftydev/io';
import { markModuleNamespace } from '@riftydev/io/internal';
import type { ModuleRecord } from './registry.ts';

interface PrimedCjsNamespaceState {
  outer: unknown;
  hydrated: boolean;
  namedValues: Map<string, unknown>;
}

const primedCjsNamespaces = new WeakMap<Record<string, unknown>, PrimedCjsNamespaceState>();

/**
 * `namedValues` of a namespace one of whose reads threw a rifty gap (ADR-0621): that name never
 * yields a value. Only such a namespace has one: every other name's read costs what it did.
 */
class ThrewValues extends Map<string, unknown> {
  constructor(
    values: Map<string, unknown>,
    private readonly threw: Map<string, unknown>,
    private readonly outer: unknown,
  ) {
    super(values);
  }

  override get(name: string): unknown {
    // Keyed by name: the guest's value is never inspected.
    if (!this.threw.has(name)) return super.get(name);
    // Read again so the error names this use site; a read that no longer throws yields no value.
    void (this.outer as Record<string, unknown>)[name];
    throw this.threw.get(name);
  }
}

/** io's `NotImplementedError`: Node would have given a value. A throwing class check is not one. */
function isGap(error: unknown): boolean {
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

  let threw: Map<string, unknown> | undefined;
  for (const name of state.namedValues.keys()) {
    let value: unknown;
    try {
      value = (outer as Record<string, unknown> | null | undefined)?.[name];
    } catch (error) {
      // Node's snapshot turns a throwing file CJS getter into `undefined`. A builtin, or a gap of
      // rifty's (Node would give a value), never yields one.
      if (record.kind === 'builtin' || isGap(error)) {
        // Swapped at the first throw: a read later in this loop (a cycle) throws too.
        if (threw === undefined) {
          threw = new Map();
          state.namedValues = new ThrewValues(state.namedValues, threw, outer);
        }
        threw.set(name, error);
      }
    }
    state.namedValues.set(name, value);
  }

  Object.preventExtensions(namespace);
  state.hydrated = true;
  if (record.state === 'loaded') record.cjsNamespace = namespace;
  return namespace;
}

/**
 * The namespace of an ES module source its hook compiled to CommonJS (ts-node): each own property
 * of `exports` is an export of the source, read live. Undefined without the compilers' `__esModule`.
 */
export function compiledNamespaceFor(record: ModuleRecord): Record<string, unknown> | undefined {
  if (record.cjsNamespace) return record.cjsNamespace;
  const outer = record.exports as Record<string, unknown> | null | undefined;
  if (!outer?.__esModule) return undefined;
  const namespace: Record<string, unknown> = markModuleNamespace(Object.create(null));
  Object.defineProperty(namespace, Symbol.toStringTag, { value: 'Module' });
  for (const name of Object.keys(outer).sort()) {
    if (name !== '__esModule') defineGetter(namespace, name, () => outer[name]);
  }
  record.cjsNamespace = Object.preventExtensions(namespace);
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
      state.namedValues.set(name, Object.hasOwn(outer, name) ? outer[name] : undefined);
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
