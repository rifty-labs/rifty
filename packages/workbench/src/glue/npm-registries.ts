/**
 * The registries of npm's settings: which one has a package, and which key of `.npmrc` a request
 * carries (npm-registry-fetch `auth.js`, Arborist `#registryResolved`, 11.21.3). What the registry
 * proxy serves goes through it and carries no key; any other registry is asked from here.
 */
import { fetchHost } from '@riftydev/io/internal/primitives';
import { type PackageRegistry, RegistryClient } from '@riftydev/npm-client';
import type { Vfs } from '@riftydev/vfs';
import { NPM_REGISTRY, type NpmConfigSource, npmrcFiles, readNpmConfig } from './npm-config.ts';

interface Address {
  readonly url: URL;
  /** Its `user:pass@`, which goes nowhere but into the header. */
  readonly basic?: string;
}

function addressOf(text: string, setting: string): Address {
  if (!URL.canParse(text)) throw new Error(`the ${setting} of npm's settings is not a URL`);
  const url = new URL(text);
  const { username, password } = url;
  url.username = url.password = '';
  return username || password
    ? { url, basic: `Basic ${btoa(`${username}:${password}`)}` }
    : { url };
}

/** UTF-8 on both sides, as npm's `auth.js` writes it. */
function loginOf(name: string, password: string, setting: string): string {
  if (!/^(?:[\w+/-]{4})*(?:[\w+/-]{2,3}=*)?$/.test(password))
    throw new Error(`the ${setting} of npm's settings is not base64`);
  const base64 = password.replaceAll('-', '+').replaceAll('_', '/').replaceAll('=', '');
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const login = new TextEncoder().encode(`${name}:${new TextDecoder().decode(bytes)}`);
  return btoa(String.fromCharCode(...login));
}

/** `own`: npm's settings name a registry that is not the connected one: the resolver knows no other. */
export async function projectRegistry(
  vfs: Vfs,
  source: NpmConfigSource,
  flags: Readonly<Record<string, string>>,
  connected: RegistryClient,
): Promise<{ readonly registry: PackageRegistry; readonly own: boolean }> {
  const config = await readNpmConfig(vfs, source);
  const setting = (key: string) => flags[key] || config.get(key)?.value || undefined;
  // On demand: a sandbox may be composed without net.
  const { connectedRegistry } = await import('./connected-registry.ts');
  const home = connectedRegistry() ?? NPM_REGISTRY;
  // An empty one is no address in npm either.
  const common = addressOf(flags.registry || (config.get('registry')?.value ?? home), 'registry');
  assertKeysHaveHosts(await npmrcFiles(vfs, source), common.url);
  const keys = [...Object.keys(flags), ...config.keys()];
  if (!keys.some((key) => /^\/\/|registry/.test(key))) return { registry: connected, own: false };

  const served = [NPM_REGISTRY, home].map((address) => new URL(address).host);
  /** Where the proxy has it. */
  const proxied = ({ host, href, pathname, search }: URL): string | undefined => {
    if (served.includes(host)) return `${connected.baseUrl}${pathname}${search}`;
    return `${href}/`.startsWith(`${connected.baseUrl}/`) ? href : undefined;
  };
  const registryOf = (name: string): Address => {
    const key = name.startsWith('@') ? `${name.split('/')[0]}:registry` : 'registry';
    const own = setting(key);
    return own ? addressOf(own, key) : common;
  };

  /** The key of the nearest address above `url`, else that of the registry on the same host. */
  const keyOf = (url: URL, registry: URL): string | undefined => {
    for (let at = `//${url.host}${url.pathname}`; at !== '//'; at = at.replace(/([^/]+|\/)$/, '')) {
      const token = setting(`${at}:_authToken`);
      if (token) return `Bearer ${token}`;
      const auth = setting(`${at}:_auth`);
      if (auth) return `Basic ${auth}`;
      const [name, password] = [setting(`${at}:username`), setting(`${at}:_password`)];
      if (name && password) return `Basic ${loginOf(name, password, `${at}:_password`)}`;
    }
    const isElsewhere = url.host !== registry.host || url.href === registry.href;
    return isElsewhere ? undefined : keyOf(registry, registry);
  };
  /** Refused here, by node-fetch's rule: the browser's error may quote it. */
  const authorizationOf = ({ url, basic }: Address, registry = url): string | undefined => {
    const key = keyOf(url, registry) ?? basic;
    if (key === undefined || /^[\t\x20-\x7e\x80-\xff]*$/.test(key)) return key;
    throw new Error(`the key for ${url.origin}/ has a character no HTTP header can carry`);
  };

  /** Arborist's: a lock names npm's registry for whichever is the common one. */
  const replaced = (resolved: URL): URL => {
    const set = setting('replace-registry-host') ?? 'npmjs';
    const from = URL.canParse(set) ? new URL(set) : undefined;
    const host = from?.hostname ?? (set === 'npmjs' ? 'registry.npmjs.org' : set);
    const under = (path: string, prefix: string) =>
      path === prefix || path.startsWith(`${prefix}/`);
    const [prefix, path] = [from?.pathname, common.url.pathname].map((it) =>
      it?.replace(/\/$/, ''),
    );
    // With a port in it: pacote's `remote.js`.
    if (set === resolved.host && host !== resolved.hostname)
      return new URL(resolved.pathname, common.url);
    if (set !== 'always' && host !== resolved.hostname) return resolved;
    if (prefix && !under(resolved.pathname, prefix)) return resolved;
    const url = new URL(resolved);
    url.protocol = common.url.protocol;
    url.hostname = common.url.hostname;
    url.port = common.url.port;
    if (prefix) url.pathname = path + url.pathname.slice(prefix.length);
    else if (path && !under(url.pathname, path)) url.pathname = path + url.pathname;
    return url;
  };

  const direct = (baseUrl: string, authorization: string | undefined) =>
    new RegistryClient({
      baseUrl,
      fetch: (address, init) =>
        fetchHost(address, {
          ...init,
          ...{ credentials: 'omit', referrerPolicy: 'no-referrer' },
          ...(authorization && { headers: { authorization } }),
        }),
    });
  const explained = (error: Error, registry: URL, key?: string, viaProxy?: string): Error => {
    const { code = '' } = error as { readonly code?: string };
    const at = registry.href;
    const because = (reason: string) =>
      Object.assign(new Error(`${error.message}: ${reason}`, { cause: error }), code && { code });
    if (viaProxy !== undefined)
      return key && /^E40[134]$/.test(code)
        ? because(`the key for ${at} was not sent, it would pass through the registry proxy`)
        : error;
    // Not the browser's own words: they may quote the header.
    if (error.name === 'TypeError')
      return new Error(`${at} is down, or does not let this page read it (CORS)`);
    if (code === 'E401' || code === 'E403')
      return because(key ? `${at} refused the key it was given` : `there is no key for ${at}`);
    // An answer that is not JSON.
    return code || error.name === 'SyntaxError' ? because(at) : error;
  };

  const isConnected = (url: URL) => proxied(url)?.replace(/\/$/, '') === connected.baseUrl;

  const registry: PackageRegistry = {
    async getPackument(name, options) {
      const { url, basic } = registryOf(name);
      const asked = `${url.href.replace(/\/$/, '')}/${name.replace('/', '%2f')}`;
      const key = authorizationOf({ url: new URL(asked), basic }, url);
      const viaProxy = proxied(url);
      const client = isConnected(url)
        ? connected
        : viaProxy === undefined
          ? direct(url.href, key)
          : new RegistryClient({ baseUrl: viaProxy });
      return await client.getPackument(name, options).catch((error) => {
        throw explained(error, url, key, viaProxy);
      });
    },
    async getTarball(resolved, options = {}) {
      const { url, basic } = addressOf(resolved, 'package address');
      const from = registryOf(options.packageName ?? '').url;
      const at = replaced(url);
      const key = authorizationOf({ url: at, basic }, from);
      const viaProxy = proxied(at);
      const client = viaProxy === undefined ? direct(at.href, key) : connected;
      return await client.getTarball(viaProxy ?? at.href, options).catch((error) => {
        throw explained(error, new URL('/', at), key, viaProxy);
      });
    },
  };
  const named = keys.filter((key) => key === 'registry' || /^@.+:registry$/.test(key));
  const own = named.some((key) => {
    const address = setting(key);
    return address !== undefined && !isConnected(addressOf(address, key).url);
  });
  return { registry, own };
}

/** npm takes no key that does not say whose it is (@npmcli/config `validate`), file by file. */
function assertKeysHaveHosts(files: Awaited<ReturnType<typeof npmrcFiles>>, registry: URL): void {
  const refused = ['_authtoken', '-authtoken', '_auth', '_authToken', 'username', '_password'];
  const problems = files.flatMap(({ from, entries }) =>
    refused
      .filter((key) => entries.get(key))
      .map((key) => {
        const where = `${from === '.npmrc' ? 'project' : 'user'} config`;
        const pair = { username: '_password', _password: 'username' }[key];
        if (/authtoken/.test(key) || (pair && !entries.get(pair)))
          return `\`${key}\` is not allowed in ${where}`;
        const to = `//${registry.host}${new URL('.', registry).pathname}:${key}`;
        return `\`${key}\` must be renamed to \`${to}\` in ${where}`;
      }),
  );
  if (problems.length > 0)
    throw Object.assign(new Error(`Invalid auth configuration found: ${problems.join(', ')}`), {
      code: 'ERR_INVALID_AUTH',
    });
}
