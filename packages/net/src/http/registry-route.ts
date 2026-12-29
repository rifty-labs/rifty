import {
  type CorsProxy,
  NotImplementedError,
  answeredAddress,
  corsProxyAddress,
  fetchNodeNetwork,
  installCorsProxy,
} from '@riftydev/io';

type Mapping = { origin: string; base: string };
let mapping: Mapping | undefined;

export function registryOrigin(value: unknown): string {
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#@\\]+\/?$/i.test(value))
    throw new TypeError('registryOrigin must be an HTTP(S) origin');
  return new URL(value).origin;
}

/** The host's routes: its registry, its proxy for sites without CORS. */
export function installHttpRegistry(config: string | undefined): void {
  if (!config) return;
  const { origin, base, corsProxy } = JSON.parse(config) as Partial<Mapping> & {
    corsProxy?: CorsProxy;
  };
  installCorsProxy(corsProxy);
  if (origin === undefined || base === undefined) return;
  if (mapping) throw new Error('HTTP registry already installed');
  mapping = { origin: registryOrigin(origin), base: new URL(base).href };
}

/** The registry this host routes to, by its own name. */
export function connectedRegistry(): string | undefined {
  return mapping?.origin;
}

export function isRegistryOrigin(origin: string): boolean {
  return mapping?.origin === origin;
}

const privateHeaders = new Set(['authorization', 'proxy-authorization', 'cookie', 'npm-otp']);

/** Only the host can opt a public origin into its registry route. */
export async function fetchHttp(
  url: string,
  init: RequestInit & { headers: [string, string][] },
  lifetime?: 'socket',
): Promise<Response> {
  const target = new URL(url);
  const mapped = mapping?.origin === target.origin ? mapping : undefined;
  const proxied = mapped ? undefined : corsProxyAddress(target, init.method ?? 'GET', init.headers);
  let destination = proxied ?? url;
  if (mapped) {
    const method = init.method ?? 'GET';
    if (
      method !== 'GET' &&
      method !== 'HEAD' &&
      !(method === 'POST' && target.pathname.startsWith('/-/npm/v1/security/'))
    )
      throw new NotImplementedError('http.registry.credentials', `${method} ${target.pathname}`);
    for (const [name] of init.headers) {
      if (privateHeaders.has(name.toLowerCase()))
        throw new NotImplementedError(
          'http.registry.credentials',
          'the mapped route does not carry credentials',
        );
    }
    const base = new URL(mapped.base);
    base.pathname = base.pathname.replace(/\/$/, '') + target.pathname;
    base.search = target.search;
    destination = base.href;
    init.redirect = 'manual';
  }
  if (destination !== url) {
    // The program's is of the address it asked, not of the one its request goes to.
    init.headers = init.headers.filter(([name]) => name.toLowerCase() !== 'host');
    init.credentials = 'omit';
    init.referrerPolicy = 'no-referrer';
  }
  try {
    const response = await fetchNodeNetwork(destination, init, lifetime);
    if (
      mapped &&
      (response.type === 'opaqueredirect' || [301, 302, 303, 307, 308].includes(response.status))
    ) {
      await response.body?.cancel();
      throw new NotImplementedError('http.registry.redirect', target.href);
    }
    if (proxied) answeredAddress(response);
    return response;
  } catch (error) {
    if (mapped && error instanceof NotImplementedError && error.feature === 'fetch.opaqueResponse')
      throw new NotImplementedError('http.registry.redirect', target.href);
    // Chromium does not distinguish a CORS refusal from other network failures.
    if (error instanceof TypeError && !error.cause) {
      const hint =
        !mapped && !proxied && target.protocol === 'https:'
          ? " (for a site that allows no other there is the host's `corsProxy` option)"
          : '';
      throw new TypeError(`${target.origin}: ${error.message}${hint}`, { cause: error });
    }
    throw error;
  }
}
