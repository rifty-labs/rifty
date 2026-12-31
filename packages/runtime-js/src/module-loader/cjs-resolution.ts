/**
 * Port of Node.js v24.16.0 `lib/internal/modules/cjs/loader.js`, Copyright Node.js contributors, MIT
 * (`node-cli-info/generated/node.LICENSE`): `Module._resolveFilename`, `_findPath` and
 * `_resolveLookupPaths`, each asking `Module` for the others, over rifty's resolver (ADR-0708).
 */
import { isAbsolute, joinPath } from '@riftydev/vfs/internal';
import {
  type LoadingMembers,
  type ModuleInstance,
  type ModuleTables,
  isLoaderBuiltin,
} from '../builtins/module.ts';
import { dirname, resolve } from '../builtins/path.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { ERR_INVALID_ARG_TYPE, validators } from '../internal/node-validators.ts';
import { ModuleLoadError } from './errors.ts';
import { type Requirer, cannotFind, requireStackOf } from './not-found-errors.ts';
import { withConditions } from './resolver-profile.ts';
import type { Resolver } from './resolver.ts';

/** A package scope ends at `node_modules`. */
const IN_NO_PACKAGE = '/node_modules/[module]';

export function createCjsResolution(
  Module: (new (id: string, parent?: ModuleInstance | null) => ModuleInstance) & ModuleTables,
  resolver: Resolver,
  realPath: (path: string) => string,
  /** What the members get for the defaults: Node's `options.conditions` is a `Set`. */
  defaults: ReadonlySet<string>,
): Pick<LoadingMembers, '_resolveFilename' | '_findPath' | '_resolveLookupPaths'> {
  const underSet = <T>(given: Iterable<string> | undefined, run: () => T): T =>
    given === undefined || given === defaults ? run() : withConditions([...given], run);

  const _resolveLookupPaths: LoadingMembers['_resolveLookupPaths'] = (request, parent) => {
    if (isLoaderBuiltin(request)) return null;
    if (request[0] !== '.' || (request.length > 1 && !'./'.includes(request[1] as string))) {
      const own = parent?.paths as string[] | undefined;
      return [...(own ?? []), ...resolver.globalPaths];
    }
    if (!parent?.id || !parent.filename) return ['.'];
    return [dirname(parent.filename)];
  };

  /** Taken from the cwd and checked as they are searched: Node never reaches one behind the first hit. */
  function* searched(paths: readonly unknown[]): Iterable<string> {
    for (const dir of paths) {
      if (typeof dir !== 'string')
        throw new ERR_INVALID_ARG_TYPE('paths', 'array of strings', paths);
      yield resolve(dir);
    }
  }

  /**
   * `request` from `fromFile`'s package and names, then in `lookup`; undefined where none has it.
   * `own`: only the module rifty has in place of a package's native binding. `asking`: Node's `trySelf`
   * or `imports`, which read the package of `fromFile`, the asking module's.
   */
  function find(
    request: string,
    fromFile: string,
    lookup?: Iterable<string>,
    own = false,
    asking = false,
  ): string | undefined {
    try {
      const target = resolver.resolvePath(request, {
        fromFile,
        esm: false,
        lookup,
        ownSearch: own,
        byModule: asking,
      });
      if (target.kind === 'builtin') return own ? target.id.slice(5) : undefined;
      if (own) return undefined;
      return target.canonical ? target.path : realPath(target.path);
    } catch (error) {
      if (!(error instanceof ModuleLoadError) || error.specifier !== request || !error.requireStack)
        throw error;
      return undefined;
    }
  }

  const _findPath: LoadingMembers['_findPath'] = (request, paths, _isMain, conditions) => {
    const absolute = isAbsolute(request);
    if (!absolute && !paths?.length) return false;
    const dirs = absolute ? [''] : (paths as readonly string[]);
    // Node keeps no answer of an `exports`, so none of other conditions.
    const kept = conditions === undefined || conditions === defaults;
    const key = `${request}\0${dirs.join('\0')}`;
    const known = Module._pathCache[key];
    if (known && kept) return known;
    // The resolver would answer the builtin or an `imports` name; Node's looks for a package of it.
    const spelled = isLoaderBuiltin(request) || request[0] === '#' ? `./${request}` : request;
    const filename = underSet(conditions, () => find(spelled, IN_NO_PACKAGE, searched(dirs)));
    if (filename === undefined) return false;
    if (kept) Module._pathCache[key] = filename;
    return filename;
  };

  /** Node `trySelfParentPath`. */
  const packagePathOf = (parent: ModuleInstance | null | undefined): string | undefined => {
    if (parent?.filename) return resolve(parent.filename);
    return parent?.id === '<repl>' || parent?.id === 'internal/preload'
      ? joinPath(getProcessCwd(), '[module]')
      : undefined;
  };

  const _resolveFilename: LoadingMembers['_resolveFilename'] = (
    request,
    parent,
    isMain,
    options,
  ) => {
    validators.validateString(request, 'request');
    if (isLoaderBuiltin(request)) return request;
    const given = options as { paths?: unknown; conditions?: Iterable<string> } | null | undefined;
    const conditions = given?.conditions || defaults;
    let paths: string[] | null;
    if (typeof given !== 'object' || given === null)
      paths = Module._resolveLookupPaths(request, parent);
    else if (!Array.isArray(given.paths)) {
      if (given.paths !== undefined)
        throw invalidArgValue('options.paths', given.paths, 'is invalid');
      paths = Module._resolveLookupPaths(request, parent);
    } else if (/^\.\.?(?:\/|$)/.test(request)) paths = given.paths;
    else {
      const stand = new Module('', null);
      const all = new Set<string>();
      // Read as often as Node does: it may be a getter.
      for (let i = 0; i < (given.paths as string[]).length; i++) {
        stand.paths = Module._nodeModulePaths((given.paths as string[])[i] as string);
        for (const dir of Module._resolveLookupPaths(request, stand) as string[]) all.add(dir);
      }
      paths = [...all];
    }
    const from = packagePathOf(parent);
    // Node reads the asking package for every request.
    const asking = from === undefined ? null : resolver.scopeOf(from);
    if (asking?.broken) throw asking.broken;
    if (from !== undefined && !/^(?:\/|\.\.?(?:\/|$))/.test(request)) {
      const imports = request[0] === '#';
      const name = !imports || (parent?.id !== 'internal/preload' && hasImports(from));
      const own =
        name &&
        underSet(conditions, () => find(request, from, imports ? undefined : [], false, true));
      if (own) {
        if (!imports && conditions === defaults)
          Module._pathCache[`${request}\0${paths?.join('\0')}`] = own;
        return own;
      }
    }
    const filename = Module._findPath(request, paths, isMain, conditions);
    if (filename) return filename;
    const named = from !== undefined && request[0] !== '#';
    const binding = named && find(request, from, searched(paths ?? []), true);
    if (binding) return binding;
    const stack = requireStackOf(parent as Requirer | null | undefined);
    throw new ModuleLoadError('MODULE_NOT_FOUND', request, cannotFind(request, stack), from, stack);
  };
  const hasImports = (file: string): boolean => {
    const scope = resolver.scopeOf(file);
    return (scope?.pkg as { imports?: unknown } | undefined)?.imports != null;
  };

  return { _resolveFilename, _findPath, _resolveLookupPaths };
}
