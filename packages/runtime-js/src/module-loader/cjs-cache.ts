import { requireCycleError } from './esm-job-state.ts';
import type { CjsModule, ModuleRecord, ModuleRegistry } from './registry.ts';

const objectHasOwn = Object.hasOwn;
const arrayIncludesPrimordial = Array.prototype.includes;
const arrayPushPrimordial = Array.prototype.push;
const ownDescriptor = Object.getOwnPropertyDescriptor;
const reflectApplyPrimordial = Reflect.apply;
const arrayIsArray = Array.isArray;

export function attachCjsChild(parent: CjsModule | null | undefined, child: CjsModule): void {
  // `Module._load` takes any parent: Node links only into a `children` array.
  const siblings: unknown = parent?.children;
  if (
    arrayIsArray(siblings) &&
    !reflectApplyPrimordial(arrayIncludesPrimordial, siblings, [child])
  ) {
    reflectApplyPrimordial(arrayPushPrimordial, siblings, [child]);
  }
}

/** Modules whose `_compile` runs ES module text right now (Node's `kIsExecuting`). */
export const runningEsmText = new WeakSet<object>();

export const CJS_CACHE_MISS = Symbol('cjsCacheMiss');

// Speculative lookup must not run a guest cache accessor twice.
export function tryLoadCachedCjs(
  id: string,
  registry: ModuleRegistry,
  cache: Record<string, CjsModule>,
  parent?: CjsModule,
): unknown {
  const entry = ownDescriptor(cache, id);
  if (!entry || !objectHasOwn(entry, 'value')) return CJS_CACHE_MISS;
  return cachedExports(entry.value as CjsModule | undefined, registry.get(id), parent);
}

export function cachedExports(
  visible: CjsModule | undefined,
  existing: ModuleRecord | undefined,
  parent?: CjsModule,
): unknown {
  if (visible === undefined || (visible === existing && existing.state === 'errored'))
    return CJS_CACHE_MISS;
  attachCjsChild(parent, visible);
  // Node `getExportsForCircularRequire`.
  if (runningEsmText.has(visible) && !visible.loaded) throw requireCycleError(visible.filename);
  return visible.exports;
}
