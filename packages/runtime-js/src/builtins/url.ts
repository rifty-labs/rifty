/**
 * `node:url`. Legacy API (`Url`, `parse`, `resolve`, `resolveObject`, `format`): Node v24.16.0's
 * own `lib/url.js`, generated (ADR-0574, `url-legacy/`), all but the class in `node-members.js` (ADR-0640). WHATWG members: the realm's `URL` /
 * `URLSearchParams`, rifty's POSIX file-URL conversions, and the domain helpers over the realm's host parser.
 */

import { NotImplementedError } from '@riftydev/io';
import { urlHttpOptions } from '@riftydev/io/internal';
import { invalidArgTypeMessage } from '../internal/node-received.ts';
import {
  URLConstructor,
  fileURLFromResolvedPath,
  fileURLToPathPosix,
} from '../internal/posix-file-url.ts';
import { lateFrom, nodeMembers } from './node-members/index.ts';
import { resolve as resolvePath } from './path.ts';
import { publicNodeProcess } from './process-public.ts';
import { toASCII } from './url-legacy/bindings.ts';
import { punycodeToCodePoints } from './url-legacy/to-ascii.ts';

// No binding named `URL`/`URLSearchParams` here: a bundle holding one renames a bundled class of
// that name (the isolate guest's Node `URL` would print as `URL2`, bundle-public-names.test.ts).
const URLSearchParamsConstructor = globalThis.URLSearchParams;
const URLPatternConstructor = (globalThis as { URLPattern?: object }).URLPattern;

export function pathToFileURL(p: string): URL {
  if (typeof p !== 'string')
    throw Object.assign(new TypeError(invalidArgTypeMessage('path', 'string', p)), {
      code: 'ERR_INVALID_ARG_TYPE',
    });
  let resolved = resolvePath(p);
  if (p.length > 0 && p[p.length - 1] === '/' && resolved[resolved.length - 1] !== '/') {
    resolved += '/';
  }
  return fileURLFromResolvedPath(resolved);
}

export function fileURLToPath(u: URL | string): string {
  return fileURLToPathPosix(u);
}

/** Node's `set_hostname` on a `ws://` URL: the host that `domain` begins with, `''` where it is none. */
function domainToASCII(domain: unknown): string {
  // biome-ignore lint/style/noArguments: Node refuses a missing argument, not `undefined`.
  if (arguments.length < 1)
    throw Object.assign(new TypeError('The "domain" argument must be specified'), {
      code: 'ERR_MISSING_ARGS',
    });
  if (!URLConstructor) throw new NotImplementedError('url.domainToASCII');
  const host = `${domain}`.replace(/[\t\n\r]/g, '').replace(/[/?#\\].*/s, '');
  if (!host || /@|:(?![^[]*\]$)/.test(host)) return '';
  let name: string;
  try {
    name = new URLConstructor(`ws://${host}/`).hostname;
  } catch {
    return '';
  }
  // Chromium escapes a space and `*`; the URL standard refuses the one and keeps the other.
  name = name.replaceAll('%2A', '*');
  return name.includes('%') ? '' : toASCII(name);
}
function domainToUnicode(_domain: unknown): string {
  // biome-ignore lint/style/noArguments: as above.
  const ascii: string = Reflect.apply(domainToASCII, undefined, arguments);
  return ascii.replace(/(?<![^.])xn--([^.]*)/g, (label, rest) => {
    const points = punycodeToCodePoints(rest);
    return points ? String.fromCodePoint(...points) : label;
  });
}
function urlToHttpOptions(url: URL): object {
  if (url === null || (typeof url !== 'object' && typeof url !== 'function'))
    throw Object.assign(new TypeError(invalidArgTypeMessage('url', 'object', url)), {
      code: 'ERR_INVALID_ARG_TYPE',
    });
  return urlHttpOptions(url);
}

/** Node's: `parseurl` (Express, Vite) makes one for each request, and reads no file. The key keeps its name in a minified bundle. */
const { Url } = {
  Url: function (this: Record<string, unknown>): void {
    this.protocol = null;
    this.slashes = null;
    this.auth = null;
    this.host = null;
    this.port = null;
    this.hostname = null;
    this.hash = null;
    this.search = null;
    this.query = null;
    this.pathname = null;
    this.path = null;
    this.href = null;
  },
};

type Methods = Record<string, unknown>;
// Taken now: the first use comes after a program may have replaced its own.
const { getOwnPropertyDescriptors, defineProperty } = Object;
const { deleteProperty } = Reflect;
const descriptorsOf = getOwnPropertyDescriptors as (
  of: object,
) => Record<string, PropertyDescriptor | undefined>;
let made: { readonly exports: Methods; readonly methods: Methods } | undefined;
/** `lib/url.js` gives the class its methods as it runs; one the program has put there stays. */
function legacy(): NonNullable<typeof made> {
  if (made) return made;
  const { legacyUrl } = nodeMembers();
  const { prototype } = Url;
  const before = descriptorsOf(prototype);
  const exports = legacyUrl(Url, {
    NativeURL: URLConstructor as typeof URL | undefined,
    toASCII,
    publicNodeProcess,
  });
  const methods: Methods = { ...prototype };
  for (const name in late) {
    const own = before[name];
    if (own?.value === late[name]) continue;
    if (own) defineProperty(prototype, name, own);
    else deleteProperty(prototype, name);
  }
  made = { exports, methods };
  return made;
}
const late = lateFrom(() => legacy().methods, 'parse format resolve resolveObject parseHost');
Object.assign(Url.prototype, late);
const node = lateFrom(() => legacy().exports, 'parse resolve resolveObject format');

// Node's key order; `fileURLToPathBuffer` is not a rifty member.
const url = {
  Url,
  parse: node.parse,
  resolve: node.resolve,
  resolveObject: node.resolveObject,
  format: node.format,
  URL: URLConstructor,
  ...(URLPatternConstructor && { URLPattern: URLPatternConstructor }), // a gap of the isolate guest
  URLSearchParams: URLSearchParamsConstructor,
  domainToASCII,
  domainToUnicode,
  pathToFileURL,
  fileURLToPath,
  urlToHttpOptions,
};
export default url;
