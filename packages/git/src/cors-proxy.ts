import { browserGlobals } from '@riftydev/io';
import { escapedLogin } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { getSetting } from './repo-config.ts';

/**
 * Git CORS-proxy URL — D-004 (ADR-0028) tiered env-config, mirroring
 * npm-client's getRegistryBaseUrl. Smart-HTTP git over the browser hits the
 * same cross-origin wall as the npm registry; the proxy host is therefore
 * NEVER hardcoded — it comes from env, and an empty default means "no proxy
 * configured" (the transport layer decides what to do with that).
 */

/**
 * Git CORS-proxy base URL, in priority order:
 *   1. `globalThis.__RIFTY_GIT_CORS_PROXY__` (playground bootstrap),
 *   2. `globalThis.import.meta.env.RIFTY_GIT_CORS_PROXY` (Vite-style build env),
 *   3. `process.env.RIFTY_GIT_CORS_PROXY` (Node-side test harness),
 *   4. `''` (default — no proxy configured).
 *
 * Never hardcode a proxy URL elsewhere (D-004 / ADR-0028).
 */
export function getGitCorsProxyUrl(): string {
  const g = browserGlobals() as unknown as Record<string, unknown>;
  const fromBootstrap = g.__RIFTY_GIT_CORS_PROXY__;
  if (typeof fromBootstrap === 'string' && fromBootstrap.length > 0) return fromBootstrap;

  // Vite-style: globalThis.import?.meta?.env?.RIFTY_GIT_CORS_PROXY
  const importObj = g.import;
  if (importObj && typeof importObj === 'object') {
    const meta = (importObj as { meta?: unknown }).meta;
    if (meta && typeof meta === 'object') {
      const env = (meta as { env?: unknown }).env;
      if (env && typeof env === 'object') {
        const value = (env as Record<string, unknown>).RIFTY_GIT_CORS_PROXY;
        if (typeof value === 'string' && value.length > 0) return value;
      }
    }
  }

  // Node-side (vitest, harness).
  if (typeof process !== 'undefined' && process.env) {
    const fromEnv = process.env.RIFTY_GIT_CORS_PROXY;
    if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv;
  }

  return '';
}

/**
 * The address of a proxy as `URL` writes it: there `withoutLogins` and `assertOneLogin` find the
 * login. Without the `/` at its end, which isomorphic-git adds. One that cannot be read is refused
 * without showing it.
 */
function proxyAddress(typed: string): string {
  // None, or a path of the page: for a caller's own `http`.
  if (/^(\/(?!\/)|$)/.test(typed)) return typed;
  // `URL` takes any number of slashes after the scheme, `escapedLogin` two.
  const url = URL.parse(escapedLogin(typed.replace(/^\s*(https?):[\\/]*/i, '$1://')));
  if (!url || !/^https?:$/.test(url.protocol)) {
    throw new Error(
      'cannot read the address of the git proxy: it must begin with http:// or https://, and a `/` in its login must be written `%2F`',
    );
  }
  return url.href.replace(/\/+$/, '');
}

/** The proxy of one operation: the caller's, or the repository's before the realm's. */
export async function proxyFor(
  fs: GitFs,
  dir: string,
  { useConfig, corsProxy }: { readonly useConfig: boolean; readonly corsProxy: string },
): Promise<string> {
  const saved = useConfig ? await getSetting(fs, dir, 'http.corsProxy') : undefined;
  return proxyAddress(saved ?? corsProxy);
}
