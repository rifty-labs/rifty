/**
 * The legacy API of `node:url`: Node v24.16.0's own `lib/url.js` (`url-legacy/generated/lib-url.js`, ADR-0574) over
 * what it reads from Node's internals. In `node-members.js`: Express, Vite and most others make `new Url()` alone.
 */
import { NotImplementedError, loadBuiltin, primordials } from '@riftydev/io';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../../internal/node-validators.ts';
import createLegacyUrl from '../url-legacy/generated/lib-url.js';

const ERR_INVALID_URL = nodeError(
  TypeError,
  'ERR_INVALID_URL',
  (self, input: unknown, base?: unknown) => {
    Object.assign(self, { input });
    if (base != null) Object.assign(self, { base });
    return 'Invalid URL';
  },
);
const ERR_INVALID_URI = nodeError(URIError, 'ERR_INVALID_URI', () => 'URI malformed');
/** `internal/util` `spliceOne`. */
function spliceOne(list: unknown[], index: number): void {
  for (let i = index; i + 1 < list.length; i++) list[i] = list[i + 1];
  list.pop();
}

const { ReflectApply: apply, ReflectGetOwnPropertyDescriptor: descriptorOf } =
  primordials as unknown as {
    ReflectApply: typeof Reflect.apply;
    ReflectGetOwnPropertyDescriptor: typeof Reflect.getOwnPropertyDescriptor;
  };
/** No `URL` at load (isolate guest): no value is one. */
const NoURL = { [primordials.SymbolHasInstance as symbol]: (): boolean => false };
/** The bundle's own, of `url.ts`. */
export interface UrlBindings {
  /** As the runtime loaded; `undefined` in the isolate guest. */
  readonly NativeURL: typeof URL | undefined;
  readonly toASCII: (host: string) => string;
  readonly publicNodeProcess: () => object;
}

/** Node's exports of `lib/url.js`, and the methods of `Url`. */
export function legacyUrl(
  Url: { readonly prototype: object },
  { NativeURL, toASCII, publicNodeProcess }: UrlBindings,
): { readonly exports: Record<string, unknown>; readonly methods: Record<string, unknown> } {
  const read = (name: 'hostname' | 'username' | 'password', url: URL): string =>
    apply(descriptorOf((NativeURL as typeof URL).prototype, name)!.get!, url, []) as string;

  /**
   * `bindingUrl.format(href, fragment, unicode, search, auth)` (ada, `format(URL, options)`):
   * `href` where no option changes it; otherwise the named gap (contract Acceptance 9).
   */
  function formatURL(
    href: string,
    fragment: boolean,
    unicode: boolean,
    search: boolean,
    auth: boolean,
  ): string {
    const hash = href.indexOf('#');
    const beforeHash = hash === -1 ? href : href.slice(0, hash);
    let changes = (!fragment && hash !== -1) || (!search && beforeHash.includes('?'));
    if (!changes && NativeURL !== undefined && (!auth || unicode)) {
      const parsed = new NativeURL(href);
      if (!auth && (read('username', parsed) !== '' || read('password', parsed) !== ''))
        changes = true;
      if (unicode && /(?:^|\.)xn--/.test(read('hostname', parsed))) changes = true;
    }
    if (changes)
      throw new NotImplementedError('url.format.options', 'an option that changes the href');
    return href;
  }

  /** The active process at call time: a guest's `process.emitWarning` patch is seen, as in Node. */
  const processFacade = {
    get platform(): unknown {
      return (publicNodeProcess() as { platform?: unknown }).platform;
    },
    emitWarning(...args: unknown[]): unknown {
      const active = publicNodeProcess() as { emitWarning: (...a: unknown[]) => unknown };
      return apply(active.emitWarning, active, args);
    },
  };

  const bindings: Readonly<Record<string, unknown>> = {
    encoding_binding: { toASCII },
    url: { format: formatURL },
    url_pattern: {},
    // Node walks the caller's stack to emit DEP0169 for code outside `node_modules`. rifty has no
    // such walk (removed, the user's choice 2026-11-24, ADR-0574): every caller counts as inside,
    // so `url.parse` never emits DEP0169 (declared, compat modules.md `node:url`).
    util: { isInsideNodeModules: () => true },
  };
  const modules: Readonly<Record<string, unknown>> = {
    // The object a program patches: `url.parse(s, true)` calls its `unescape`.
    querystring: loadBuiltin('querystring'),
    'internal/errors': { codes: { ERR_INVALID_ARG_TYPE, ERR_INVALID_URI, ERR_INVALID_URL } },
    'internal/validators': validators,
    'internal/util': { spliceOne },
    // `url.js` reads only `URL` (`instanceof`); rifty's WHATWG members are composed in url.ts.
    'internal/url': { URL: NativeURL ?? NoURL },
  };
  const methods = { __proto__: null } as unknown as Record<string, unknown>;
  const exports = createLegacyUrl(
    primordials,
    (id) => bindings[id],
    (id) => modules[id],
    processFacade,
    Url,
    methods,
  );
  return { exports, methods };
}
