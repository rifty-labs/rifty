/** Node's cross-realm-safe URL brand predicate (`internal/url.isURL`). */
export function isNodeUrl(value: unknown): value is URL {
  const candidate = value as
    | {
        readonly href?: unknown;
        readonly protocol?: unknown;
        readonly auth?: unknown;
        readonly path?: unknown;
      }
    | null
    | undefined;
  return Boolean(
    candidate?.href &&
      candidate.protocol &&
      candidate.auth === undefined &&
      candidate.path === undefined,
  );
}
