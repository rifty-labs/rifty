import { ModuleLoadError } from './errors.ts';

type TsconfigPaths = typeof import('./tsconfig-paths.ts');
let ready: TsconfigPaths | undefined;

/** Prepare opt-in synchronous discovery without adding compiler bytes to boot. */
export async function preloadTsconfigPaths(): Promise<void> {
  try {
    // Its own import keeps the compiler one chunk of the published package: inlined into its only
    // reader, 5 MB would ship once per build that reaches it.
    await import('./generated/typescript-browser.js');
    ready = await import('./tsconfig-paths.ts');
  } catch (cause) {
    throw new Error('TypeScript compiler chunk failed to load', { cause });
  }
}

export function requireTsconfigPaths(): TsconfigPaths {
  if (ready === undefined) {
    throw new ModuleLoadError(
      'TSCONFIG_NOT_READY',
      'autoDiscoverTsconfigPaths',
      'Call await preloadTsconfigPaths() before enabling autoDiscoverTsconfigPaths',
    );
  }
  return ready;
}
