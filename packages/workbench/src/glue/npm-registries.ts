/**
 * The registries of npm's settings: which one has a package, and which key of `.npmrc` a request
 * carries (npm-registry-fetch `auth.js`, Arborist `#registryResolved`, 11.21.3). What the registry
 * proxy serves goes through it and carries no key; any other registry is asked from here.
 */
import { browserGlobals, fetchHost } from '@riftydev/io/internal/primitives';
import { KeyNotSentError, type PackageRegistry, RegistryClient } from '@riftydev/npm-client';
import type { Vfs } from '@riftydev/vfs';
import { NPM_REGISTRY, type NpmContext, type NpmSettings } from './npm-config.ts';

interface Address {
  readonly url: URL;
  /** Its `user:pass@`, which goes nowhere but into the header. */
  readonly basic?: string;
}

function addressOf(text: string, setting: string): Address {
  if (!URL.canParse(text)) throw new Error(`the ${setting} of npm's settings is not a URL`);
  const url = new URL(text);
  if (!/^https?:$/.test(url.protocol))
    throw new Error(`the ${setting} of npm's settings is not an HTTP(S) address`);
  const { username, password } = url;
  url.username = url.password = '';
  return username || password
    ? { url, basic: `Basic ${btoa(`${username}:${password}`)}` }
    : { url };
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
  // The embedder may give a path of the page; a package names the proxy by its whole address.
  const page = browserGlobals().location?.href;
  const proxy = page
    ? new URL(connected.baseUrl, page).href.replace(/\/+$/, '')
    : connected.baseUrl;
  const byItself = URL.canParse(proxy) ? new URL(proxy) : undefined;
  const root = byItself?.pathname.replace(/\/$/, '') ?? '';
  /** Where the proxy has it; behind TLS it may write its own address with `http:`. */
  const proxied = ({ host, pathname, search }: URL): string | undefined => {
    if (served.includes(host)) return `${proxy}${pathname}${search}`;
    const isIts = host === byItself?.host && `${pathname}/`.startsWith(`${root}/`);
    return isIts ? `${proxy}${pathname.slice(root.length)}${search}` : undefined;
  };
  const isConnected = (url: URL) => proxied(url)?.replace(/\/+$/, '') === proxy;
  /** The path of a mirror's registry (Artifactory, Nexus) on the connected host that npm's settings
   * do not name: the proxy serves the host's root, the archive was asked under that path twice. */
  const underPath = (at: URL, from: URL, { packageName = '' }: { packageName?: string }) => {
    const end = at.pathname.indexOf(`/${packageName}/-/`);
    const path = packageName && at.host === served[1] && end > 0 ? at.pathname.slice(0, end) : '';
    return path && `${from.host}${from.pathname}` !== `${at.host}${path}/` ? path : undefined;
  };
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

  /** A key no header can carry is refused here, by node-fetch's rule: the browser's error may quote it. */
  const authorizationOf = ({ url, basic }: Address, name = ''): string | undefined => {
    const spec = { scope: name.startsWith('@') ? name.split('/')[0] : undefined };
    const { token, auth } = config.npm.getAuth(
      url.href,
      Object.assign(Object.create(settings), { spec }),
    );
    const key = token ? `Bearer ${token}` : auth ? `Basic ${auth}` : basic;
    if (key === undefined || /^[\t\x20-\x7e\x80-\xff]*$/.test(key)) return key;
    throw new Error(`the key for ${url.origin}/ has a character no HTTP header can carry`);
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

  /** A key goes only to an address known not to be the proxy's. */
  const direct = (baseUrl: string, name: string, authorization: string | undefined) => {
    if (authorization && !byItself) {
      const at = `${new URL(baseUrl).origin}/`;
      const reason = 'the address of the registry proxy is unknown';
      throw new KeyNotSentError(
        name,
        `the key of npm's settings for ${at} was not sent: ${reason}`,
      );
    }
    return new RegistryClient({
      baseUrl,
      fetch: (address, init) =>
        fetchHost(address, {
          ...init,
          ...{ credentials: 'omit', referrerPolicy: 'no-referrer' },
          ...(authorization && { headers: { authorization } }),
        }),
    });
  };
  const explained = (
    error: Error,
    name: string,
    registry: URL,
    key?: string,
    viaProxy?: string,
  ): Error => {
    const { code = '', origin } = error as { readonly code?: string; readonly origin?: string };
    const at = `${registry.origin}${registry.pathname}`;
    const because = (reason: string) =>
      Object.assign(new Error(`${error.message}: ${reason}`, { cause: error }), code && { code });
    if (viaProxy !== undefined) {
      if (!key || !/^E40[134]$/.test(code)) return error;
      const reason = `the key of npm's settings for ${at} was not sent: the request goes through the registry proxy`;
      const refusal = new KeyNotSentError(name, `${error.message}: ${reason}`, { cause: error });
      return Object.assign(refusal, { code });
    }
    // Not the browser's own words: they may quote the header.
    if (error.name === 'TypeError')
      return new Error(`${at} is down, or does not let this page read it (CORS)`);
    if (origin && origin !== registry.origin) {
      const keyless = key && /^E40[134]$/.test(code) ? ', which gets no key' : '';
      return because(`${at} sends to ${origin}/${keyless}`);
    }
    if (code === 'E401' || code === 'E403')
      return because(key ? `${at} refused the key it was given` : `there is no key for ${at}`);
    // An answer that is not JSON.
    return code || error.name === 'SyntaxError' ? because(at) : error;
  };

  const registry: PackageRegistry = {
    async getPackument(name, options) {
      const { url, basic } = registryOf(name);
      const asked = `${url.href.replace(/\/+$/, '')}/${name.replace('/', '%2f')}`;
      const key = authorizationOf({ url: new URL(asked), basic }, name);
      const viaProxy = proxied(url);
      const client = isConnected(url)
        ? connected
        : viaProxy === undefined
          ? direct(url.href.replace(/\/+$/, ''), name, key)
          : new RegistryClient({ baseUrl: viaProxy });
      return await client.getPackument(name, options).catch((error) => {
        throw explained(error, name, url, key, viaProxy);
      });
    },
    async getTarball(resolved, options = {}) {
      const { url } = addressOf(resolved, 'package address');
      const { url: at, basic } = replaced(resolved);
      const from = registryOf(options.packageName ?? '').url;
      const key = authorizationOf({ url: at, basic }, options.packageName);
      // An address the connected registry names: its client knows the way there, but to the host of
      // `registryOrigin`, which only this realm's route knows.
      const isOrigin = at.host === served[1] && served[1] !== served[0];
      const isItsOwn = !key && isConnected(from) && at.href === url.href && !isOrigin;
      const viaProxy = isItsOwn ? at.href : proxied(at);
      const client =
        viaProxy === undefined ? direct(at.href, options.packageName ?? at.href, key) : connected;
      return await client.getTarball(viaProxy ?? at.href, options).catch((error) => {
        const under = error.code === 'E404' && viaProxy ? underPath(at, from, options) : undefined;
        if (under === undefined)
          throw explained(error, options.packageName ?? at.href, new URL('/', at), key, viaProxy);
        const origin = `${new URL(home).origin}/`;
        const reason = `the registry proxy serves ${origin} (registryOrigin) from its root: a registry under ${under}/ is not reached through it`;
        throw Object.assign(new Error(`${error.message}: ${reason}`, { cause: error }), {
          code: error.code,
        });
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
