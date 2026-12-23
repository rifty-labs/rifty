import { captureRuntimeStartupOptions } from '@riftydev/runtime-js/internal';

/** Options one sandbox mode alone takes, refused in the other before any effect. */
export function admitModeOptions(options: {
  readonly toolchain?: unknown;
  readonly serviceWorkerScope?: unknown;
  readonly maxCpus?: unknown;
}): { readonly maxCpus?: number } {
  if (options.toolchain === undefined && 'serviceWorkerScope' in options) {
    throw new TypeError('sandbox serviceWorkerScope requires toolchain mode');
  }
  const { maxCpus } = captureRuntimeStartupOptions({ maxCpus: options.maxCpus as number });
  // Toolchain realms report 1 CPU (no-COI decision I7); a cap there would be ignored (ADR-0629).
  if (maxCpus !== undefined && options.toolchain !== undefined) {
    throw new TypeError(
      'sandbox maxCpus does not apply to toolchain mode: its realms report 1 CPU',
    );
  }
  return maxCpus === undefined ? {} : { maxCpus };
}
