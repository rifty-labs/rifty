/**
 * The registries of npm's settings: which one has a package (Arborist `#registryResolved`, 11.21.3).
 * What the registry proxy serves goes through it; any other registry is asked from here. No request
 * carries a key: where npm would send one (npm-registry-fetch `auth.js`) there is a refusal.
 */
import { fetchHost } from '@riftydev/io/internal/primitives';
import { type PackageRegistry, RegistryClient, RegistryKeyRefusal } from '@riftydev/npm-client';
import type { Vfs } from '@riftydev/vfs';
import { NPM_REGISTRY, type NpmContext, type NpmSettings } from './npm-config.ts';

interface Address {
  readonly url: URL;
  /** The setting, or the lock, whose address has a `user:pass@`. */
  readonly login?: string;
}

function addressOf(text: string, setting: string): Address {
  if (!URL.canParse(text)) throw new Error(`the ${setting} of npm's settings is not a URL`);
  const url = new URL(text);
  if (!/^https?:$/.test(url.protocol))
    throw new Error(`the ${setting} of npm's settings is not an HTTP(S) address`);
  const login = (url.username || url.password) && setting;
  url.username = url.password = '';
  return login ? { url, login } : { url };
}

export function projectRegistry(
  config: NpmSettings,
  connected: RegistryClient,
): {
  readonly registry: PackageRegistry;
  /** npm's settings name a registry that is not the connected one. */
  readonly own: boolean;
  /** Whether a package that a lock has at `resolved` comes from another one. */
  isForeign(resolved: string): boolean;
} {
  const settings = config.flat;
  const setting = (key: string) => (settings[key] as string | null | undefined) || undefined;
  const home = (config.get('registry', 'builtin') as string | undefined) ?? NPM_REGISTRY;
  const common = setting('registry') ?? NPM_REGISTRY;

  const served = [NPM_REGISTRY, home].map((address) => new URL(address).host);
  /** Where the proxy has it. */
  const proxied = ({ host, href, pathname, search }: URL): string | undefined => {
    if (served.includes(host)) return `${connected.baseUrl}${pathname}${search}`;
    return `${href}/`.startsWith(`${connected.baseUrl}/`) ? href : undefined;
  };
  const isConnected = (url: URL) => proxied(url)?.replace(/\/+$/, '') === connected.baseUrl;
  /** npm-registry-fetch's `pickRegistry`. */
  const registryOf = (name: string): Address => {
    const scopes = [name.startsWith('@') ? name.split('/')[0] : undefined, setting('scope')];
    for (const scope of scopes) {
      const key = scope && `${scope.replace(/^@?/, '@')}:registry`;
      const own = key && setting(key);
      if (own) return addressOf(own, key);
    }
    return addressOf(common, 'registry');
  };

  /** The setting of the login npm would send there. */
  const keyOf = ({ url, login }: Address, name = ''): string | undefined => {
    const spec = { scope: name.startsWith('@') ? name.split('/')[0] : undefined };
    const { token, auth, regKey, authKey } = config.npm.getAuth(
      url.href,
      Object.assign(Object.create(settings), { spec }),
    );
    return token || auth ? `${regKey}:${authKey}` : login;
  };

  /** Arborist's, then pacote's `remote.js`: a lock names npm's registry for whichever is the common
   * one. Each has its login or leaves it as npm does. */
  const replaced = (resolved: string): Address => {
    addressOf(common, 'registry');
    const registry = new URL(common);
    const set = setting('replace-registry-host') ?? 'npmjs';
    const host = set === 'npmjs' ? 'registry.npmjs.org' : set;
    const from = URL.canParse(set) ? new URL(set) : undefined;
    const under = (path: string, prefix: string) =>
      path === prefix || path.startsWith(`${prefix}/`);
    const [prefix, path] = [from?.pathname, registry.pathname].map((it) => it?.replace(/\/$/, ''));
    const url = new URL(resolved);
    const isHost = set === 'always' || (from?.hostname ?? host) === url.hostname;
    if (isHost && (!prefix || under(url.pathname, prefix))) {
      url.protocol = registry.protocol;
      url.hostname = registry.hostname;
      url.port = registry.port;
      if (prefix) url.pathname = path + url.pathname.slice(prefix.length);
      else if (path && !under(url.pathname, path)) url.pathname = path + url.pathname;
    }
    if (set === 'never' || (set !== 'always' && host !== url.host))
      return addressOf(url.href, 'resolved');
    return addressOf(new URL(url.pathname, registry).href, 'registry');
  };

  const direct = (baseUrl: string, key?: string) => {
    if (key !== undefined) {
      const from = config.data.get(config.find(key) ?? '')?.source ?? 'package-lock.json';
      throw new RegistryKeyRefusal(
        `${key} in ${from}: npm would send a login to ${new URL(baseUrl).origin}/, rifty does not yet`,
      );
    }
    return new RegistryClient({
      baseUrl,
      fetch: (address, init) =>
        fetchHost(address, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' }),
    });
  };
  const explained = (error: Error, registry: URL, key?: string, viaProxy?: string): Error => {
    const { code = '' } = error as { readonly code?: string };
    const at = registry.href;
    const because = (reason: string) =>
      Object.assign(new Error(`${error.message}: ${reason}`, { cause: error }), code && { code });
    if (viaProxy !== undefined)
      return key && /^E40[134]$/.test(code)
        ? because(`the key for ${at} was not sent, it would pass through the registry proxy`)
        : error;
    if (error.name === 'TypeError')
      return new Error(`${at} is down, or does not let this page read it (CORS)`);
    if (code === 'E401' || code === 'E403') return because(`there is no key for ${at}`);
    // An answer that is not JSON.
    return code || error.name === 'SyntaxError' ? because(at) : error;
  };

  const registry: PackageRegistry = {
    async getPackument(name, options) {
      const { url, login } = registryOf(name);
      const asked = `${url.href.replace(/\/+$/, '')}/${name.replace('/', '%2f')}`;
      const key = keyOf({ url: new URL(asked), login }, name);
      const viaProxy = proxied(url);
      const client = isConnected(url)
        ? connected
        : viaProxy === undefined
          ? direct(url.href.replace(/\/+$/, ''), key)
          : new RegistryClient({ baseUrl: viaProxy });
      return await client.getPackument(name, options).catch((error) => {
        throw explained(error, url, key, viaProxy);
      });
    },
    async getTarball(resolved, options = {}) {
      const { url } = addressOf(resolved, 'package address');
      const { url: at, login } = replaced(resolved);
      const from = registryOf(options.packageName ?? '').url;
      const key = keyOf({ url: at, login }, options.packageName);
      // An address the connected registry itself names: its client knows the way there.
      const isItsOwn = !key && isConnected(from) && at.href === url.href;
      const viaProxy = isItsOwn ? at.href : proxied(at);
      const client = viaProxy === undefined ? direct(at.href, key) : connected;
      return await client.getTarball(viaProxy ?? at.href, options).catch((error) => {
        throw explained(error, new URL('/', at), key, viaProxy);
      });
    },
  };
  const isOwn = (address: string) => !URL.canParse(address) || !isConnected(new URL(address));
  let own = isOwn(common);
  for (const key in settings) {
    const address = /^@.+:registry$/.test(key) ? setting(key) : undefined;
    own ||= address !== undefined && isOwn(address);
  }
  const isForeign = (resolved: string) => proxied(replaced(resolved).url) === undefined;
  return { registry, own, isForeign };
}

/** The registry of an install of `cwd`; `common`: all of it is in the connected one, the only one the
 * resolver knows. */
export async function installRegistry(
  vfs: Vfs,
  { cwd, config }: Pick<NpmContext, 'cwd' | 'config'>,
  connected: RegistryClient,
): Promise<{ readonly registry: PackageRegistry; readonly common: boolean }> {
  const { registry, own, isForeign } = projectRegistry(config, connected);
  if (own) return { registry, common: false };
  // npm takes a tree without a lock from what node_modules says it is.
  let lock = `${cwd}/package-lock.json`;
  if (!(await vfs.exists(lock))) lock = `${cwd}/node_modules/.package-lock.json`;
  if (!(await vfs.exists(lock))) return { registry, common: true };
  try {
    const { packages } = JSON.parse(await vfs.readFileText(lock)) as {
      readonly packages?: Readonly<Record<string, { readonly resolved?: unknown }>>;
    };
    const at = Object.values(packages ?? {}).map(({ resolved }) => resolved);
    return {
      registry,
      common: !at.some((it) => URL.canParse(String(it)) && isForeign(String(it))),
    };
  } catch {
    // The install says what is wrong with it.
    return { registry, common: false };
  }
}
