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

/** What `require.cache` shows, not through a guest's getter: Node asks once, to load the module. */
export function visibleModule(cache: Record<string, CjsModule>, id: string): CjsModule | undefined {
  const entry = ownDescriptor(cache, id);
  return entry && objectHasOwn(entry, 'value') ? (entry.value as CjsModule) : undefined;
}

export function tryLoadCachedCjs(
  id: string,
  registry: ModuleRegistry,
  cache: Record<string, CjsModule>,
  parent?: CjsModule,
): unknown {
  return cachedExports(visibleModule(cache, id), registry.get(id), parent);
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

/**
 * Node's CommonJS translator reads a new module after `load`: `{}` unless that loaded the file, never
 * an earlier load. A file an `import` holds is loaded again into `beside`.
 */
export function importedModule(
  id: string,
  registry: ModuleRegistry,
  beside: ModuleRegistry,
  cache: () => Record<string, CjsModule>,
  load: () => unknown,
): { readonly exports: unknown } {
  const earlier = registry.get(id);
  const earlierBeside = beside.get(id);
  load();
  const made = registry.get(id);
  const madeBeside = beside.get(id);
  return (
    cache()[id] ??
    (made === earlier ? undefined : made) ??
    (madeBeside === earlierBeside ? undefined : madeBeside) ?? { exports: {} }
  );
}
