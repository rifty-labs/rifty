/**
 * Port of Node.js v24.16.0 `lib/internal/modules/package_json_reader.js` `findPackageJSON`, Copyright
 * Node.js contributors, MIT (`node-cli-info/generated/node.LICENSE`), over rifty's resolver. In `module-hooks.js`.
 */
import { joinPath } from '@riftydev/vfs/internal';
import { dirname } from '../builtins/path.ts';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../internal/node-validators.ts';
import { fileURLFromResolvedPath, isNodeUrl } from '../internal/posix-file-url.ts';
import type { HookedLoadingSeams } from './hooked-loading.ts';
import { ERR_PACKAGE_NOT_FOUND } from './not-found-errors.ts';

const ERR_MISSING_ARGS = nodeError(
  TypeError,
  'ERR_MISSING_ARGS',
  () => 'The "specifier" argument must be specified',
);
const ERR_INVALID_MODULE_SPECIFIER = nodeError(
  TypeError,
  'ERR_INVALID_MODULE_SPECIFIER',
  (_: Error, request: string, from: string) =>
    `Invalid module "${request}" is not a valid package name imported from ${from}`,
);

export function createFindPackageJSON(
  { vfs, resolver, loadBuiltin }: HookedLoadingSeams,
  parseUrl: (text: string, base?: string) => URL | undefined,
  /** Throws `ERR_INVALID_URL`. */
  refuseUrl: (text: string) => never,
  /** Node's `defaultResolve`: past the hooks. */
  defaultResolve: (specifier: string, parentURL: string) => string,
): (...args: unknown[]) => string | undefined {
  const pathOf = (url: string): string =>
    (loadBuiltin('node:url') as { fileURLToPath(url: string): string }).fileURLToPath(url);
  /** Its own `package.json` is a directory's nearest. */
  const nearest = (path: string): string | undefined => {
    const scope = resolver.scopeOf(path.endsWith('/') ? `${path}.` : path);
    if (scope?.broken) throw scope.broken;
    return scope ? joinPath(scope.dir, 'package.json') : undefined;
  };

  function ofPackage(request: string, parent: URL): string {
    const name = /^(?:@[^/]*\/)?[^/]*/.exec(request)?.[0] as string;
    if (/^\.|%|\\/.test(name) || /^@[^/]*$/.test(name))
      throw new ERR_INVALID_MODULE_SPECIFIER(request, pathOf(parent.href));
    if (parent.protocol !== 'file:') {
      if (parseUrl('./x', parent.href) === undefined)
        refuseUrl(`./node_modules/${name}/package.json`);
    }
    const from = pathOf(parent.href);
    const scope = resolver.scopeOf(from);
    if (scope?.broken) throw scope.broken;
    if (scope?.pkg.exports != null && scope.pkg.name === name)
      return joinPath(scope.dir, 'package.json');
    for (let dir = dirname(from); ; dir = dirname(dir)) {
      const found = joinPath(dir, 'node_modules', name);
      if (vfs.statSyncOrNull(found)?.isDirectory) return joinPath(found, 'package.json');
      if (dir === '/') throw new ERR_PACKAGE_NOT_FOUND(name, from, false);
    }
  }

  return (...args) => {
    if (args.length === 0) throw new ERR_MISSING_ARGS();
    const [given, base = 'data:'] = args;
    if (typeof given === 'symbol') throw new ERR_INVALID_ARG_TYPE('specifier', 'string', given);
    const specifier = `${given}`;
    let parent: URL | undefined;
    if (isNodeUrl(base)) parent = base as URL;
    else {
      validators.validateString(base, 'base');
      const text = base as string;
      parent =
        text[0] === '/' ? fileURLFromResolvedPath(text) : (parseUrl(text) ?? refuseUrl(text));
    }
    if (specifier && !/^[./]/.test(specifier) && parseUrl(specifier) === undefined)
      return ofPackage(specifier, parent);
    let url: string;
    try {
      url = defaultResolve(specifier, parent.href);
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ERR_UNSUPPORTED_DIR_IMPORT') throw error;
      url = (error as { url: string }).url;
    }
    return nearest(pathOf(url));
  };
}
