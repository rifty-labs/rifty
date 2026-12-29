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

/** As published: whatever stands there. */
interface NapiManifest {
  readonly optionalDependencies?: unknown;
  readonly napi?: { readonly packageName?: unknown; readonly targets?: unknown } | null;
}

/** What npm takes for a new package's name (`validate-npm-package-name`). */
const PACKAGE_NAME = /^(?:@[a-z0-9~][a-z0-9-._~]*\/)?[a-z0-9~][a-z0-9-._~]*$/;

/** Targets whose build is `-wasm32-wasi`; `wasm32-wasip1` has its own name. Threads need memory that a page without isolation cannot share. */
const WITH_THREADS = ['wasm32-wasip1-threads', 'wasm32-wasi-preview1-threads', 'wasm32-wasi'];

/** The builds the package `name@version` declares and does not list, the one for this host first. */
export function unlistedWasmBindings(
  { name, version }: WasmBinding,
  { napi, optionalDependencies }: NapiManifest,
  tier: ShadowRuntimeTier | undefined,
): readonly WasmBinding[] {
  if (!Array.isArray(napi?.targets)) return [];
  const prefix = typeof napi.packageName === 'string' ? napi.packageName : name;
  const targets: readonly unknown[] = napi.targets;
  const names = [
    ...(WITH_THREADS.some((target) => targets.includes(target)) ? [`${prefix}-wasm32-wasi`] : []),
    ...(targets.includes('wasm32-wasip1') ? [`${prefix}-wasm32-wasip1`] : []),
  ];
  const listed = Object(optionalDependencies) as Readonly<Record<string, unknown>>;
  if (names.some((binding) => listed[binding] !== undefined || !PACKAGE_NAME.test(binding)))
    return [];
  return (tier === 'coi' ? names : names.reverse()).map((binding) => ({ name: binding, version }));
}
