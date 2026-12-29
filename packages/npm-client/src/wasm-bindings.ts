/**
 * napi-rs packages publish their native code as one package for each platform, and a WebAssembly
 * build beside them. Newer ones do not list that one in `optionalDependencies`, so npm leaves it
 * out, and a loader without native code finds nothing. What is published each declares in its own
 * package.json: `napi.targets`, and the names by napi-rs's rule (its CLI's `parseTriple`).
 */
import type { ShadowRuntimeTier } from '@riftydev/shadow-registry/internal';

export interface WasmBinding {
  readonly name: string;
  readonly version: string;
}

interface NapiManifest {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly napi?: { readonly packageName?: unknown; readonly targets?: unknown };
}

/** Targets whose build is `-wasm32-wasi`; `wasm32-wasip1` has its own name. Threads need memory that a page without isolation cannot share. */
const WITH_THREADS = ['wasm32-wasip1-threads', 'wasm32-wasi-preview1-threads', 'wasm32-wasi'];

/** The builds a package declares and does not list, the one for this host first. */
export function unlistedWasmBindings(
  { name, version, napi, optionalDependencies = {} }: NapiManifest,
  tier: ShadowRuntimeTier | undefined,
): readonly WasmBinding[] {
  if (typeof name !== 'string' || typeof version !== 'string') return [];
  if (!Array.isArray(napi?.targets)) return [];
  const prefix = typeof napi.packageName === 'string' ? napi.packageName : name;
  const targets: readonly unknown[] = napi.targets;
  const names = [
    ...(WITH_THREADS.some((target) => targets.includes(target)) ? [`${prefix}-wasm32-wasi`] : []),
    ...(targets.includes('wasm32-wasip1') ? [`${prefix}-wasm32-wasip1`] : []),
  ];
  if (names.some((binding) => optionalDependencies[binding] !== undefined)) return [];
  return (tier === 'coi' ? names : names.reverse()).map((binding) => ({ name: binding, version }));
}
