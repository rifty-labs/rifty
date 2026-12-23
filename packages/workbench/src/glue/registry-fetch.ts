import { fetchHost } from '@riftydev/io/internal/primitives';
/**
 * Fetcher for `@riftydev/npm-client.RegistryClient` that routes every request
 * through the configured npm-registry proxy.
 *
 * Without rewriting, the registry returns `dist.tarball` as a fully-qualified
 * `https://registry.npmjs.org/...` URL. Fetching that from the browser
 * succeeds for the packument (CORS-friendly JSON), but routing both metadata
 * and tarballs through one configured proxy keeps COEP/CORP behavior explicit.
 */
import { type Fetcher, RegistryClient, getRegistryBaseUrl } from '@riftydev/npm-client';

export const NPM_PUBLIC_REGISTRY = 'https://registry.npmjs.org';

interface ProxiedRegistryFetchOptions {
  readonly proxyPrefix?: string;
  readonly fetcher?: Fetcher;
}

interface ProxiedRegistryClientOptions {
  readonly proxyPrefix?: string;
  readonly fetcher?: Fetcher;
}

function registryProxyPrefix(value: string | undefined): string {
  return (value ?? getRegistryBaseUrl()).replace(/\/$/, '');
}

export function proxiedRegistryFetch(options: ProxiedRegistryFetchOptions = {}): Fetcher {
  const proxyPrefix = registryProxyPrefix(options.proxyPrefix);
  const fetcher = options.fetcher ?? fetchHost;

  return async (url: string, init?: RequestInit) => {
    const rewritten = url.startsWith(NPM_PUBLIC_REGISTRY)
      ? proxyPrefix + url.slice(NPM_PUBLIC_REGISTRY.length)
      : url;
    return fetcher(rewritten, init);
  };
}

export function createProxiedRegistryClient(
  options: ProxiedRegistryClientOptions = {},
): RegistryClient {
  const proxyPrefix = registryProxyPrefix(options.proxyPrefix);
  return new RegistryClient({
    baseUrl: proxyPrefix,
    fetch: proxiedRegistryFetch({ proxyPrefix, fetcher: options.fetcher }),
  });
}

// Only the configured public registry may supply twin bytes. Never forward credentials.
export function twinRegistry(origin: string, base: string, fetcher: Fetcher = fetchHost) {
  return new RegistryClient({
    baseUrl: origin,
    maxRetries: 0,
    stallTimeoutMs: 30_000,
    fetch: (url, init) => {
      const target = new URL(url);
      if (target.origin !== origin || target.username || target.password || target.hash)
        throw Error('invalid twin registry URL');
      const proxy = new URL(base);
      proxy.pathname = proxy.pathname.replace(/\/$/, '') + target.pathname;
      proxy.search = target.search;
      return fetcher(proxy.href, {
        ...init,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: {
          accept: target.pathname.endsWith('.tgz')
            ? 'application/octet-stream'
            : 'application/vnd.npm.install-v1+json',
        },
      }).then((response) => {
        if (response.status === 404) {
          void response.body?.cancel().catch(() => {});
          throw Error('missing-twin');
        }
        return response;
      });
    },
  });
}
