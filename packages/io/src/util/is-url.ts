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

/**
 * `lib/internal/url.js` `urlToHttpOptions`, past its argument check. `http.request` takes for a URL
 * what has `href` and `protocol` (above): the rest may be missing.
 */
export function urlHttpOptions(url: URL): object {
  const { hostname, pathname, port, username, password, search } = url;
  return {
    __proto__: null,
    ...url,
    protocol: url.protocol,
    hostname: hostname && hostname[0] === '[' ? hostname.slice(1, -1) : hostname,
    hash: url.hash,
    search,
    pathname,
    path: `${pathname || ''}${search || ''}`,
    href: url.href,
    ...(port !== '' && { port: Number(port) }),
    ...((username || password) && {
      auth: `${decodeURIComponent(username)}:${decodeURIComponent(password)}`,
    }),
  };
}
