/** Node's lib/zlib.js over a core (`require` its loader), anew per call (`../../zlib.ts`). */
export function evaluateNodeZlib(
  require: (id: string) => unknown,
  internalBinding: (id: string) => unknown,
  process: object,
  primordials: object,
): Record<string, unknown>;
