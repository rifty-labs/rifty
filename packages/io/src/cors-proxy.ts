/**
 * The host's proxy for sites that let no page read them (`corsProxy`, ADR-0742): a request to a
 * listed origin goes to `<url>/<host>/<path>`, the form of isomorphic-git's proxies. It leaves the
 * page, so it carries no login. The list says what goes there; it fences nothing, a program can ask
 * the proxy itself: which sites it reaches is for the proxy to say.
 */
import { NotImplementedError } from './errors.ts';

export interface CorsProxy {
  /** Where the proxy answers: an absolute HTTP(S) address without credentials, query or fragment. */
  readonly url: string;
  /** `https:` origins, whole. */
  readonly origins: readonly string[];
}

let proxy: CorsProxy | undefined;

/** The host's option checked, its address resolved on the page. */
export function corsProxyOption(value: unknown, page: string | undefined): CorsProxy {
  const { url, origins } = (value ?? {}) as { url?: unknown; origins?: unknown };
  const base = typeof url === 'string' && url.trim() ? URL.parse(url, page) : null;
  if (!base || !/^https?:$/.test(base.protocol) || base.username || base.password)
    throw new TypeError('corsProxy.url must be an HTTP(S) address without credentials');
  if (/[?#]/.test(base.href)) throw new TypeError('corsProxy.url must end with a path');
  if (!Array.isArray(origins) || origins.length === 0)
    throw new TypeError('corsProxy.origins must list the origins the proxy is for');
  return {
    url: base.href.replace(/\/+$/, ''),
    origins: origins.map((origin: unknown) => {
      if (typeof origin !== 'string' || !/^https:\/\/[^/?#@\\]+\/?$/i.test(origin))
        throw new TypeError('corsProxy.origins must be https: origins, as https://example.com');
      return new URL(origin).origin;
    }),
  };
}

/** `routes`: what a host tells its realms of the network, a JSON record (net's `installHttpRegistry` reads its registry). */
export function installCorsProxy(routes: string | undefined): void {
  proxy = routes ? (JSON.parse(routes) as { corsProxy?: CorsProxy }).corsProxy : undefined;
}

export function throughCorsProxy({ origin }: URL): boolean {
  return proxy?.origins.includes(origin) === true;
}

/** Where the request goes instead, or `undefined`: straight to its site. */
export function corsProxyAddress(
  target: URL,
  method: string,
  headers: Iterable<readonly [string, string]>,
): string | undefined {
  if (!proxy || !throughCorsProxy(target)) return undefined;
  // git reads by POST too; a push asks for its service first.
  const reads =
    method === 'GET' || method === 'HEAD'
      ? target.searchParams.get('service') !== 'git-receive-pack'
      : method === 'POST' && target.pathname.endsWith('/git-upload-pack');
  if (!reads)
    throw new NotImplementedError(
      'corsProxy.method',
      `${method} ${target.origin}: the host's proxy only reads`,
    );
  for (const [name] of headers)
    if (/^(?:proxy-)?authorization$/i.test(name))
      throw new NotImplementedError(
        'corsProxy.credentials',
        `the host's proxy for ${target.origin} is given no login (git: name one you trust with it in RIFTY_GIT_CORS_PROXY)`,
      );
  const { href, hash, origin, host } = target;
  return `${proxy.url}/${host}${href.slice(origin.length, href.length - hash.length)}`;
}

/** The address a request through the proxy got its answer of. The proxy leads a redirect to its own form; to a site not listed it is refused. */
export function answeredAddress(response: Response): string {
  const { url } = response;
  if (!proxy || !url.startsWith(`${proxy.url}/`)) return url;
  const real = new URL(`https://${url.slice(proxy.url.length + 1)}`);
  if (throughCorsProxy(real)) return real.href;
  void response.body?.cancel().catch(() => {});
  throw new NotImplementedError('corsProxy.redirect', `to ${real.origin}, which is not listed`);
}
