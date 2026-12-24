import { nodeInternals } from '@riftydev/io';

/** Node's `internal/errors` `AbortError`, the realm's one class: `code` `ABORT_ERR`, `cause` from `options`. */
const load = () => nodeInternals('internal/errors').AbortError;
export const AbortError = /* @__PURE__ */ load() as new (
  message?: string,
  options?: { cause?: unknown },
) => Error & { code: string };
export type AbortError = InstanceType<typeof AbortError>;
