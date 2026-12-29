import { NotImplementedError, type SocketRef, fetchNodeNetwork } from '@riftydev/io';

type Mapping = { origin: string; base: string };
let mapping: Mapping | undefined;

export function registryOrigin(value: unknown): string {
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#@\\]+\/?$/i.test(value))
    throw new TypeError('registryOrigin must be an HTTP(S) origin');
  return new URL(value).origin;
}

export function installHttpRegistry(config: string | undefined): void {
  if (!config) return;
  if (mapping) throw new Error('HTTP registry already installed');
  const { origin, base } = JSON.parse(config) as Mapping;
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
  lifetime?: 'socket' | SocketRef,
): Promise<Response> {
  const target = new URL(url);
  const mapped = mapping?.origin === target.origin ? mapping : undefined;
  let destination = url;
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
    // The program's is of the address it asked, not of the one its request goes to.
    init.headers = init.headers.filter(([name]) => name.toLowerCase() !== 'host');
    init.credentials = 'omit';
    init.referrerPolicy = 'no-referrer';
    init.redirect = 'manual';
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
    return response;
  } catch (error) {
    if (mapped && error instanceof NotImplementedError && error.feature === 'fetch.opaqueResponse')
      throw new NotImplementedError('http.registry.redirect', target.href);
    // Chromium does not distinguish a CORS refusal from other network failures.
    if (error instanceof TypeError && !error.cause) {
      throw new TypeError(`${target.origin}: ${error.message}`, { cause: error });
    }
    throw error;
  }
}
