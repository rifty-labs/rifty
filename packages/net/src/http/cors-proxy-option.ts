import type { CorsProxy } from '@riftydev/io/internal/primitives';

/** The host's option checked, its address resolved on the page. */
export function corsProxyOption(value: unknown, page: string | undefined): CorsProxy {
  const { url, origins } = (value ?? {}) as { url?: unknown; origins?: unknown };
  let base: URL | undefined;
  try {
    if (typeof url === 'string' && url.trim()) base = new URL(url, page); // `URL.parse`: Chromium 126.
  } catch {}
  if (!base || !/^https?:$/.test(base.protocol) || base.username || base.password)
    throw new TypeError('corsProxy.url must be an HTTP(S) address without credentials');
  if (/[?#]/.test(base.href)) throw new TypeError('corsProxy.url must end with a path');
  if (!Array.isArray(origins) || origins.length === 0)
    throw new TypeError('corsProxy.origins must list the origins the proxy is for');
  return {
    url: base.href.replace(/\/+$/, ''),
    origins: origins.map((origin: unknown) => {
      if (typeof origin !== 'string' || !/^https:\/\/[^/?#@*\\]+\/?$/i.test(origin))
        throw new TypeError('corsProxy.origins must be https: origins, as https://example.com');
      return new URL(origin).origin;
    }),
  };
}
