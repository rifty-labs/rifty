import { NotImplementedError } from '@riftydev/io';
import { isNativeError } from '@riftydev/io/internal';

/** Preserve a named product gap hidden by a dependency's bounded error wrapper. */
export function declaredGapCause(error: unknown): NotImplementedError | null {
  let current = error;
  for (let depth = 0; depth <= 8; depth += 1) {
    try {
      // No Proxy: its traps are the program's, and one may never return.
      if (!isNativeError(current)) return null;
      if (current instanceof NotImplementedError) return current;
      if (depth === 8) return null;
      current = current.cause;
    } catch {
      return null;
    }
  }
  return null;
}
