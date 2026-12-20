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

// The `paths` array the loader gave each record: another one (`new Module`, a reassignment) is
// the guest's, so its `require` goes through `module.require` (`module._resolveFilename.paths`).
const loaderPaths = new WeakMap<object, unknown>();

export function giveLoaderPaths(record: { paths?: unknown }, paths: string[]): void {
  record.paths = paths;
  loaderPaths.set(record, paths);
}

/** Whether `module.paths` is still the array the loader assigned. */
export function hasLoaderPaths(module: { readonly paths?: unknown }): boolean {
  return loaderPaths.get(module) === module.paths;
}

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
  return visible.exports;
}
