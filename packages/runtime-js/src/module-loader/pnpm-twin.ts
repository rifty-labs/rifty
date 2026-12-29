import type { TwinSubstitutionHook } from './twin-substitution.ts';

const RUN = /^process\.exitCode = await runWasm\(.*\)$/m;

/**
 * `@pnpm/wasm`'s entry. Its program sometimes ends by a fault of its own (`memory access out of bounds`
 * while an install runs inside `pnpm run`; met on Node 24.16.0 too), told there by wasm frames alone.
 */
export function pnpmTwinSource(
  scope: {
    readonly dir: string;
    readonly pkg: { readonly name?: string; readonly version?: string };
  },
  path: string,
  source: string,
  hook?: TwinSubstitutionHook,
): string | undefined {
  if (
    scope.pkg.name !== '@pnpm/wasm' ||
    path !== `${scope.dir}/dist/pnpm.mjs` ||
    !hook?.owns?.(scope)
  )
    return;
  return source.replace(
    RUN,
    (run) => `try {
  ${run}
} catch (error) {
  if (error?.name !== 'RuntimeError') throw error;
  console.error('pnpm ${scope.pkg.version} crashed: ' + error.message + ' in its WebAssembly build. The fault is in pnpm itself, Node has it too. What it was doing is not finished: run the command again.');
  process.exitCode = 1;
}`,
  );
}
