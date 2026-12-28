/**
 * `node:url`. Legacy API (`Url`, `parse`, `resolve`, `resolveObject`, `format`): Node v24.16.0's
 * own `lib/url.js`, generated (ADR-0574, `url-legacy/`). WHATWG members: the realm's `URL` /
 * `URLSearchParams` and rifty's POSIX file-URL conversions. ada-backed helpers are named gaps.
 */

import { NotImplementedError } from '@riftydev/io';
import { urlHttpOptions } from '@riftydev/io/internal';
import { invalidArgTypeMessage } from '../internal/node-received.ts';
import {
  URLConstructor,
  fileURLFromResolvedPath,
  fileURLToPathPosix,
} from '../internal/posix-file-url.ts';
import { resolve as resolvePath } from './path.ts';
import { legacy } from './url-legacy/bindings.ts';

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

/** ada's WHATWG host parser (owner: backlog node-url-legacy-format-and-helpers). */
function domainToASCII(..._args: unknown[]): never {
  throw new NotImplementedError('url.domainToASCII');
}
function domainToUnicode(..._args: unknown[]): never {
  throw new NotImplementedError('url.domainToUnicode');
}
function urlToHttpOptions(url: URL): object {
  if (url === null || (typeof url !== 'object' && typeof url !== 'function'))
    throw Object.assign(new TypeError(invalidArgTypeMessage('url', 'object', url)), {
      code: 'ERR_INVALID_ARG_TYPE',
    });
  return urlHttpOptions(url);
}

const { url: node } = legacy;

// Node's key order; `fileURLToPathBuffer` is not a rifty member.
const url = {
  Url: node.Url,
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
