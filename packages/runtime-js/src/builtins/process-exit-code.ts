/**
 * `process.exitCode` and the exit status, on io's `primordials`: a guest's replacement
 * decides neither (PR #486). Read through the object: a name of its own per intrinsic at the top
 * level of `guest.js` costs heap (the isolate's `memoryLimitMb` floor, `limits.test.ts`).
 */
import { primordials } from '@riftydev/io';
import { withCode } from '../internal/primordial-error.ts';

export const RIFTY_PROCESS_EXIT = 'RIFTY_PROCESS_EXIT';

export interface RiftyProcessExitSignal extends Error {
  readonly code: typeof RIFTY_PROCESS_EXIT;
  readonly exitCode: number;
}

export function isRiftyProcessExit(value: unknown): value is RiftyProcessExitSignal {
  try {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { readonly code?: unknown }).code === RIFTY_PROCESS_EXIT &&
      typeof (value as { readonly exitCode?: unknown }).exitCode === 'number'
    );
  } catch {
    // A guest's value that cannot be read (a revoked Proxy, a throwing getter) is none of ours.
    return false;
  }
}

/** A process exit code is a uint8 (`exit(256)` → 0, `exit(-1)` → 255). */
export function toUint8ExitCode(n: number): number {
  return ((primordials.MathTrunc(n) % 256) + 256) % 256;
}

function outOfRange(received: string): Error {
  return withCode(
    new primordials.RangeError(
      `The value of "code" is out of range. It must be an integer. Received ${received}`,
    ),
    'ERR_OUT_OF_RANGE',
  );
}

export function coerceExitCode(v: unknown): number {
  if (v === undefined || v === null) return 0;
  if (typeof v === 'number') {
    if (primordials.NumberIsInteger(v)) return v;
    throw outOfRange(`${v}`);
  }
  if (typeof v === 'string') {
    const n = primordials.Number(v);
    if (primordials.StringPrototypeTrim(v) !== '' && primordials.NumberIsInteger(n)) return n;
    throw outOfRange(`'${v}'`);
  }
  throw withCode(
    new primordials.TypeError(
      `The "code" argument must be of type number or string. Received ${typeof v}`,
    ),
    'ERR_INVALID_ARG_TYPE',
  );
}
