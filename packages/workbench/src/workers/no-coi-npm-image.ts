import { noCoiNpmFallback, noCoiNpmImageUrl } from '@riftydev/runtime-js/internal';

/** The npm image is the only npm (`npmImageMode: 'replace'`): `npx` is its file. Shell and its absence alike. */
export function originalNpm(): boolean {
  return noCoiNpmImageUrl() !== undefined && noCoiNpmFallback() === undefined;
}
