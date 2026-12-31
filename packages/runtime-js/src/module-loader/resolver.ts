import { isBuiltinSpecifier, isNodeBuiltinSpecifier, primordials } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { dirname, isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { fileURLToPathPosix } from '../internal/posix-file-url.ts';
import { hasURLScheme } from '../internal/url-scheme.ts';
import { dataUrlImport } from './data-url.ts';
import { ModuleLoadError, pathNotExported } from './errors.ts';
import { importUrl, isMarkedPath } from './import-url.ts';
import {
  ERR_MODULE_NOT_FOUND,
  ERR_PACKAGE_NOT_FOUND,
  ERR_UNSUPPORTED_DIR_IMPORT,
  type Requirer,
  mainNotFound,
  requireNotFound,
} from './not-found-errors.ts';
import { type ExportsField, pickMainEntry, readWhole, substituteStar } from './package-config.ts';
import { atCwd, nodeModulesPaths, readGlobalPaths } from './package-dirs.ts';
import {
  type PackageReader,
  type PkgCache,
  createPkgCache,
  findPackageScope,
  packageAt,
  readPackageJson,
} from './package-scope.ts';
import { withWatcherBinding } from './parcel-watcher-binding.ts';
import {
  type ModuleAnalysisLookup,
  type ModuleKind,
  type ModuleRoute,
  type PackageScopeRecord,
  type ResolvedModule,
  readResolvedModule,
  readsPackageType,
} from './resolved-module-read.ts';
import {
  type FileDirResolutionOrder,
  IMPORT_RESOLUTION,
  REQUIRE_EXTENSIONS,
  TSCONFIG_RESOLUTION,
  activeConditions,
  conditionsImposed,
  requireResolutionOrder,
} from './resolver-profile.ts';
import { type ModuleTree, type StatCache, createStatCache } from './stat-cache.ts';
import type { TsconfigPathResolution } from './tsconfig-paths.ts';
import { requireTsconfigPaths } from './tsconfig-preload.ts';
import type { TwinSubstitution } from './twin-substitution.ts';

const { SafeMap, StringPrototypeIncludes } = primordials;
const objectCreate = Object.create;
const safeReflectApply = Reflect.apply.bind(Reflect);
const stringEndsWithPrimordial = String.prototype.endsWith;

function safeEndsWith(value: string, suffix: string): boolean {
  return safeReflectApply(stringEndsWithPrimordial, value, [suffix]) as boolean;
}

export type { ModuleKind, ResolvedModule };

export interface ResolveOptions {
  /** The file (or directory) doing the import. Used for relative paths and node_modules walk. */
  readonly fromFile: string;
  /** ESM (true) or CJS (false) mode — selects conditions and legacy suffix fallback. */
  readonly esm: boolean;
  /**
   * `require.resolve(id, { paths })`, in place of `fromFile`'s own: base directories for a relative
   * request, `node_modules` ones for a bare one; an absolute or `#` request ignores them, as Node.
   */
  readonly lookup?: Iterable<string> | undefined;
  /** A search Node has not: `node --watch` is not told of it. */
  readonly ownSearch?: boolean;
  /** The process entry (`node <file>`): Node's `run_main` format rules for the file. */
  readonly main?: boolean;
  /** The file a `file:` URL names and no other, as Node's `import`: the main module's. */
  readonly exact?: boolean;
  /** The module that asks: a miss names it and its parents. */
  readonly requiredBy?: Requirer | undefined;
  /** A module's own `require`, as Node gave it: `fromFile` is its file. */
  readonly byModule?: boolean;
  /** The package `Module._resolveFilename` found asking, `null` for none; else the resolver looks for it. */
  readonly asking?: PackageScopeRecord | null | undefined;
}

/**
 * tsconfig-style path aliases (ADR-0066): `pattern → target(s)`, each target an
 * **absolute** VFS path pattern. Patterns carry at most one `*`; the specifier's
 * `*` capture is substituted into the target. Targets are an ordered candidate
 * list (a bare string = one element) — first to resolve to an existing file wins.
 * Explicit maps are still the fastest/most-controlled path. When
 * `autoDiscoverTsconfigPaths` is enabled, the resolver uses TypeScript's own
 * config parser to locate `tsconfig.json`, follow `extends`, interpret
 * `baseUrl`, and compute this same absolute map. Off by default =
 * Node-faithful resolution.
 */
export type PathAliases = Readonly<Record<string, string | readonly string[]>>;

/** Options for {@link createResolver}. */
export interface ResolverOptions {
  /** tsconfig-style path aliases (ADR-0066). Absent = Node-faithful resolution. */
  readonly paths?: PathAliases;
  /**
   * If true, locate the nearest `tsconfig.json` for the importing file and derive
   * path aliases from `compilerOptions.paths` with the real TypeScript parser.
   * Requires `await preloadTsconfigPaths()` before construction (ADR-0382).
   * Explicit {@link paths} win when both are supplied; no preload required there.
   */
  readonly autoDiscoverTsconfigPaths?: boolean;
  /** Optional load-time native-package → twin redirect hook. */
  readonly twinSubstitution?: TwinSubstitution;
  /** Analyses of files computed ahead, by the bytes a read returns (an isolate's template). */
  readonly precomputedAnalysis?: ModuleAnalysisLookup;
}

export type ResolvedPath = (
  | { readonly kind: 'builtin'; readonly id: string }
  | { readonly kind: 'file'; readonly path: string; readonly canonical: boolean }
) & {
  /** Query and hash an `import` gave it. */
  readonly suffix?: string;
};

export interface Resolver {
  resolve(specifier: string, opts: ResolveOptions): ResolvedModule;
  resolvePath(specifier: string, opts: ResolveOptions): ResolvedPath;
  readResolved(filePath: string, route?: ModuleRoute): ResolvedModule;
  scopeOf(filePath: string, reader?: PackageReader): PackageScopeRecord | null;
  /** The package whose `type` Node reads to load the file by `route`; none is read for some suffixes. */
  typeScope(filePath: string, route?: ModuleRoute): PackageScopeRecord | null;
  readonly hasTwins: boolean;
  /** `NODE_PATH` and Node's own, as the process started. */
  readonly globalPaths: readonly string[];
  /**
   * Drop the resolver-internal caches (package.json parses + resolution memo).
   * Called by `loader.invalidate()` on BOTH the full-clear and targeted arms —
   * the caches are input-keyed and cannot be pruned by module id, so any
   * invalidate clears them whole (perf #5/#15). See Q-2026-06-06-320/321.
   */
  clearCaches(): void;
  /** The twin hook's replacement for a resolved CommonJS main, if any. */
  mainSource?(id: string, dir: string | null): string | undefined;
  /** The next program of a loader that outlives one looks for its files anew. */
  forgetProgram(): void;
  readonly stats: StatCache;
  /** The real path of a file `require` found; from then on it is `canonical`, as Node's `realpathCache` has it. */
  realFile(path: string): string;
}

export function createResolver(
  store: FsSync,
  resolverOpts: ResolverOptions = {},
  requireExtensions: () => readonly string[] = () => REQUIRE_EXTENSIONS,
): Resolver {
  const vfs = linkView(store);
  const explicitPaths = resolverOpts.paths;
  const autoDiscoverTsconfigPaths = resolverOpts.autoDiscoverTsconfigPaths === true;
  const tsconfig =
    autoDiscoverTsconfigPaths && explicitPaths === undefined ? requireTsconfigPaths() : undefined;
  // package.json parse cache (perf #5). N sibling imports from one package
  // re-decoded+re-parsed its package.json N times; cache by absolute path.
  // Cleared whole in `loader.invalidate()` (both arms) — `load-fixture` reload
  // overwrites package.json then invalidates, so a stale `type`/`main`/`exports`
  // would silently flip ESM/CJS classification.
  // Node's own maps: a guest's `Map.prototype.get` run mid-lookup could move the file about to be read.
  const pkgCache = createPkgCache();
  const stats = createStatCache(vfs);
  // Resolution memo (perf #15): key `esm\0fromDir\0specifier` -> resolved
  // file-id. NEVER caches not-found (guest writes / npm install create files
  // without firing invalidate) nor the ERR_PACKAGE_PATH_NOT_EXPORTED throw.
  // Cleared whole on ANY invalidate (input-keyed; cannot prune by resolved id).
  const resolveCache = new SafeMap<string, string>();
  // Files read as modules: one asks from its directory without a look whether it is one.
  const modules = new SafeMap<string, true>();
  const forgetProgram = () => {
    stats.clear();
    pkgCache.held.clear();
  };
  let canonicalPathCache = objectCreate(null) as Record<string, string>;
  const nearestTsconfigCache = new SafeMap<string, string | null>();
  const tsconfigResolutionCache = new SafeMap<string, TsconfigPathResolution | null>();
  const twinHook = resolverOpts.twinSubstitution?.(vfs);
  const globalPaths = readGlobalPaths();
  const orderFor = (esm: boolean) =>
    esm ? IMPORT_RESOLUTION : requireResolutionOrder(requireExtensions());
  // Read once, before guest code: a guest's later `Object.prototype.precomputedAnalysis` is none.
  const precomputed = resolverOpts.precomputedAnalysis;
  const scopeOf = (filePath: string, reader?: PackageReader) =>
    findPackageScope(vfs, pkgCache, filePath, reader);
  const typeScope = (filePath: string, route?: ModuleRoute) =>
    scopeOf(filePath, route && readsPackageType(filePath, route) ? route : undefined);
  const finish = (p: string, route: ModuleRoute = 'require'): ResolvedModule => {
    const resolved = readResolvedModule(vfs, p, typeScope, twinHook, route, false, precomputed);
    modules.set(resolved.id, true);
    if (route === 'require' && !resolved.twinCandidate) canonicalPathCache[p] = resolved.id;
    return resolved;
  };
  // Allocate once: tsx's function-name descriptor can inherit a guest's get/set.
  const fileTarget = (p: string, esm: boolean): ResolvedPath => {
    // A first-seen spelling may be a symlink. Only the real filename keys require.cache.
    const id = esm ? undefined : canonicalPathCache[p];
    return { kind: 'file', path: id ?? p, canonical: id !== undefined };
  };
  const dirOf = (file: string): string =>
    isAbsolute(file) && vfs.statSyncOrNull(file)?.isDirectory ? file : dirname(file);
  const resolveFile = (specifier: string, opts: ResolveOptions, byUrl = false): ResolvedPath => {
    if (specifier.startsWith('node:') || isBuiltinSpecifier(specifier)) {
      const prefixed = specifier.startsWith('node:');
      const name = prefixed ? specifier.slice(5) : specifier;
      // `node:` names Node's builtins only, never an embedder's own module (`rifty:host`).
      if (!(prefixed ? isNodeBuiltinSpecifier(specifier) : isBuiltinSpecifier(name))) {
        throw new ModuleLoadError(
          'MODULE_NOT_FOUND',
          specifier,
          `Built-in '${specifier}' is not implemented`,
          opts.fromFile,
        );
      }
      return { kind: 'builtin', id: `node:${name}` };
    }

    const tree = opts.esm ? vfs : stats.tree;
    const itself = specifier === opts.fromFile && isAbsolute(specifier);
    const isFile = itself || (opts.byModule && modules.has(opts.fromFile));
    const fromDir = isFile ? dirname(opts.fromFile) : dirOf(opts.fromFile);
    // Node's walk to the asking package is by the module's filename as spelled.
    const own = opts.byModule && fromDir !== opts.fromFile;
    const askingPackage = (): PackageScopeRecord | null => {
      const found = () =>
        own ? scopeOf(opts.fromFile, 'require') : scopeOf(joinPath(fromDir, 'package.json'));
      const { asking = found() } = opts;
      if (asking?.broken) throw asking.broken;
      void asking?.pkg.exports;
      return asking;
    };
    if (opts.exact && isAbsolute(specifier)) {
      if (resolveExactPackageTarget(vfs, specifier)) return fileTarget(specifier, opts.esm);
      throw importNotFound(vfs, pkgCache, specifier, opts.fromFile, fromDir);
    }

    if (specifier.startsWith('#')) {
      // `require` first asks the asking package whether it has `imports` at all.
      const asked = opts.esm || askingPackage()?.pkg.imports != null;
      const filePath = asked
        ? resolveImportsSpecifier(
            tree,
            pkgCache,
            specifier,
            fromDir,
            opts.esm,
            orderFor(opts.esm),
            opts.fromFile,
          )
        : null;
      if (filePath === null) {
        throw new ModuleLoadError(
          'MODULE_NOT_FOUND',
          specifier,
          `Cannot find package import '${specifier}' (imported from '${opts.fromFile}')`,
          opts.fromFile,
        );
      }
      return fileTarget(filePath, opts.esm);
    }

    // tsconfig-style path aliases (ADR-0066): only for bare specifiers and
    // only when a pattern matches — so real `@scope/pkg` packages are untouched.
    // A pattern match that resolves no file skips `baseUrl` (matching TypeScript),
    // then falls through to the bare node_modules walk.
    if (!isRelativeSpecifier(specifier) && !isAbsolute(specifier)) {
      const tsconfigResolution = resolutionFor(fromDir);
      if (tsconfigResolution !== undefined) {
        const aliased: PathAliasResolution =
          tsconfigResolution.paths !== undefined
            ? resolvePathAlias(vfs, pkgCache, specifier, tsconfigResolution.paths)
            : { status: 'no-match' };
        if (aliased.status === 'resolved') return fileTarget(aliased.path, opts.esm);
        if (
          aliased.status === 'no-match' &&
          tsconfigResolution.baseUrl !== undefined &&
          tsconfig?.shouldPrependTsconfigBaseUrl(specifier)
        ) {
          const baseUrlResolved = resolveAsFileOrDir(
            vfs,
            pkgCache,
            joinPath(tsconfigResolution.baseUrl, specifier),
            TSCONFIG_RESOLUTION,
          );
          if (baseUrlResolved !== null) return fileTarget(baseUrlResolved, opts.esm);
        }
      }
    }

    // Resolution memo (perf #15): a HIT skips the node_modules walk, and a cached CJS require hits
    // `require.cache` without re-reading source bytes. Only successes: a later-created file resolves.
    const resolveKey = `${opts.esm ? 1 : 0}\0${fromDir}\0${specifier}`;
    // A new URL of a deleted file is not found: a memo would answer for it.
    const memo = !byUrl && !opts.lookup && !conditionsImposed();
    const cached = memo ? resolveCache.get(resolveKey) : undefined;
    const asks = !opts.esm && !opts.main && (!itself || opts.byModule);
    const asking = asks ? askingPackage() : undefined; // Node's `require` reads it first.
    if (cached !== undefined) return fileTarget(cached, opts.esm);

    const answer = { exported: false };
    const filePath = resolveSpecifierToFile(
      tree,
      pkgCache,
      specifier,
      fromDir,
      opts.fromFile,
      opts.esm,
      orderFor(opts.esm),
      opts.lookup,
      answer,
      opts.esm ? undefined : globalPaths,
      asking,
    );
    if (filePath === null) {
      const entry =
        isAbsolute(specifier) && normalizePath(specifier) === normalizePath(opts.fromFile);
      throw opts.esm && !entry
        ? importNotFound(vfs, pkgCache, specifier, opts.fromFile, fromDir)
        : requireNotFound(specifier, opts.fromFile, entry, opts.requiredBy);
    }
    // Node keeps no request a package's `exports` answered: a file found earlier may be gone by the next.
    const gone = answer.exported && !opts.esm && stats.kept && !vfs.statSyncOrNull(filePath);
    if (memo && !gone) resolveCache.set(resolveKey, filePath);
    return fileTarget(filePath, opts.esm);
  };
  /** The path an `import` names is a URL's; the entry's, and a file's own given back, is as written. */
  const resolvePath = withWatcherBinding(scopeOf, (specifier, opts): ResolvedPath => {
    if (!opts.esm || opts.main || specifier === opts.fromFile) return resolveFile(specifier, opts);
    const marked = isMarkedPath(specifier);
    if (!marked && !hasURLScheme(specifier, 'file')) return resolveFile(specifier, opts);
    const url = importUrl(specifier, opts.fromFile, marked ? dirOf(opts.fromFile) : undefined);
    const suffix = url.search + url.hash;
    try {
      // A path's URL names its file alone: no suffix or index tried (Node `finalizeResolution`).
      const at = marked ? { ...opts, exact: true } : opts;
      const found = resolveFile(fileURLToPathPosix(url), at, true);
      return suffix === '' ? found : { ...found, suffix };
    } catch (error) {
      const missing = error as { url?: string };
      if (missing.url) missing.url += suffix;
      throw error;
    }
  });
  return {
    forgetProgram,
    stats,
    realFile(path) {
      const real = vfs.realpathSync(path);
      canonicalPathCache[path] = real;
      return real;
    },
    clearCaches() {
      forgetProgram();
      pkgCache.parsed.clear();
      resolveCache.clear();
      modules.clear();
      canonicalPathCache = objectCreate(null) as Record<string, string>;
      nearestTsconfigCache.clear();
      tsconfigResolutionCache.clear();
      twinHook?.clearCaches?.();
    },
    ...(twinHook?.mainSource && {
      mainSource: (id: string, dir: string | null) => twinHook.mainSource?.(id, dir),
    }),
    resolvePath,
    readResolved: finish,
    scopeOf,
    typeScope,
    hasTwins: twinHook !== undefined,
    globalPaths,
    resolve(specifier, opts) {
      // A URL for `import` alone: `require` takes every string for a name or a path.
      const data = opts.esm ? dataUrlImport(specifier, opts.fromFile) : undefined;
      if (data) return data;
      const target = resolvePath(specifier, opts);
      if (target.kind === 'builtin') {
        return { id: target.id, kind: 'builtin', source: '', packageRoot: null };
      }
      const found = finish(target.path, opts.main ? 'main' : opts.esm ? 'import' : 'require');
      const { suffix } = target;
      return suffix === undefined ? found : { ...found, suffix };
    },
  };

  function resolutionFor(fromDir: string): TsconfigPathResolution | undefined {
    if (explicitPaths !== undefined) return { paths: explicitPaths };
    if (tsconfig === undefined) return undefined;
    let configPath = nearestTsconfigCache.get(fromDir);
    if (configPath === undefined) {
      configPath = tsconfig.findNearestTsconfig(vfs, fromDir);
      nearestTsconfigCache.set(fromDir, configPath);
    }
    if (configPath === null) return undefined;
    let resolution = tsconfigResolutionCache.get(configPath);
    if (resolution === undefined) {
      resolution = tsconfig.loadTsconfigPathResolution(vfs, configPath);
      tsconfigResolutionCache.set(configPath, resolution);
    }
    return resolution ?? undefined;
  }
}

/** `import` that finds nothing: Node v24.16.0 `esm/resolve.js` `finalizeResolution`, `packageResolve`. */
function importNotFound(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  specifier: string,
  fromFile: string,
  fromDir: string,
  /** Who asks for the package. */
  packageFor = fromFile,
): Error {
  let path: string;
  if (isRelativeSpecifier(specifier)) path = joinPath(fromDir, specifier);
  else if (isAbsolute(specifier)) path = normalizePath(specifier);
  else {
    const [head = '', scoped = '', ...rest] = specifier.split('/');
    const name = head[0] === '@' ? `${head}/${scoped}` : head;
    const subpath = (head[0] === '@' ? rest : [scoped, ...rest]).join('/');
    const packageDir = nodeModulesPaths(fromDir)
      .map((dir) => joinPath(dir, name))
      .find((dir) => vfs.statSyncOrNull(dir)?.isDirectory);
    if (packageDir === undefined) return new ERR_PACKAGE_NOT_FOUND(name, packageFor, false);
    if (subpath === '' && !specifier.endsWith('/')) {
      const manifest = joinPath(packageDir, 'package.json');
      const { main = 'index.js' } = readPackageJson(vfs, pkgCache, manifest, 'import') ?? {};
      return new ERR_PACKAGE_NOT_FOUND(joinPath(packageDir, main), fromFile, false);
    }
    path = joinPath(packageDir, subpath);
  }
  const directory = hasTrailingDirectorySegment(specifier);
  if (directory && path !== '/') path += '/';
  return importFindsNone(path, fromFile, directory || vfs.statSyncOrNull(path)?.isDirectory);
}

function importFindsNone(path: string, fromFile: string, directory: boolean | undefined): Error {
  const Missing = directory ? ERR_UNSUPPORTED_DIR_IMPORT : ERR_MODULE_NOT_FOUND;
  return new Missing(path, fromFile, true);
}

/** A relative specifier (`./x`, `../x`, `.`, `..`) — never alias- or bare-resolved. */
export function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier === '.' ||
    specifier === '..'
  );
}

function resolveSpecifierToFile(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  specifier: string,
  fromDir: string,
  fromFile: string,
  esm: boolean,
  order: FileDirResolutionOrder,
  lookup?: Iterable<string>,
  answer?: { exported: boolean },
  behind: readonly string[] = [],
  asking?: PackageScopeRecord | null,
): string | null {
  // Node `_findPath`: `./x/`, `.` and `..` name a directory only.
  const find = (base: string) =>
    !hasTrailingDirectorySegment(specifier)
      ? resolveAsFileOrDir(vfs, pkgCache, base, order)
      : vfs.statSyncOrNull(base)?.isDirectory
        ? resolveAsDirectory(vfs, pkgCache, base, order)
        : null;
  if (isRelativeSpecifier(specifier)) {
    for (const dir of lookup ?? [fromDir]) {
      const found = find(joinPath(dir, specifier));
      if (found !== null) return found;
    }
    return null;
  }
  if (isAbsolute(specifier)) return find(normalizePath(specifier));
  return resolveBareSpecifier(
    vfs,
    pkgCache,
    specifier,
    fromDir,
    fromFile,
    esm,
    order,
    lookup,
    answer,
    behind,
    asking,
  );
}

/**
 * Resolve a specifier against a {@link PathAliases} map (ADR-0066). Picks the
 * most-specific pattern (exact > wildcard; among wildcards, longest prefix then
 * suffix), substitutes the `*` capture into its ordered targets, returns the
 * first that resolves to an existing file. A matched miss is distinct from no
 * match because TypeScript does NOT try `baseUrl` after a matching `paths` key
 * fails, though it may still continue to package resolution.
 */
type PathAliasResolution =
  | { readonly status: 'resolved'; readonly path: string }
  | { readonly status: 'matched-miss' }
  | { readonly status: 'no-match' };

function resolvePathAlias(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  specifier: string,
  paths: PathAliases,
): PathAliasResolution {
  const match = matchAliasPattern(paths, specifier);
  if (match === null) return { status: 'no-match' };
  for (const target of match.targets) {
    const substituted = match.star === null ? target : target.replace(/\*/g, match.star);
    const resolved = resolveAsFileOrDir(
      vfs,
      pkgCache,
      normalizePath(substituted),
      TSCONFIG_RESOLUTION,
    );
    if (resolved !== null) return { status: 'resolved', path: resolved };
  }
  return { status: 'matched-miss' };
}

interface AliasMatch {
  /** Ordered candidate target patterns for the winning alias key. */
  readonly targets: readonly string[];
  /** The `*` capture, or `null` for an exact (star-less) pattern. */
  readonly star: string | null;
}

/**
 * Pick the most-specific {@link PathAliases} key matching `specifier`. An exact
 * (star-less) key matches the whole specifier and, with full length as its base,
 * outranks any wildcard. Among wildcards: longest prefix, ties broken by longest
 * suffix — same model as `findWildcard`. Keys with more than one `*` are ignored
 * (tsc rule).
 */
function matchAliasPattern(paths: PathAliases, specifier: string): AliasMatch | null {
  let bestKey: string | null = null;
  let bestStar: string | null = null;
  let bestBaseLen = -1;
  let bestTrailerLen = -1;
  for (const key of Object.keys(paths)) {
    const starIdx = key.indexOf('*');
    if (starIdx === -1) {
      if (key !== specifier) continue;
      // Exact match: treat the whole key as the static base, no trailer, no capture.
      if (key.length > bestBaseLen) {
        bestKey = key;
        bestStar = null;
        bestBaseLen = key.length;
        bestTrailerLen = 0;
      }
      continue;
    }
    const prefix = key.slice(0, starIdx);
    const suffix = key.slice(starIdx + 1);
    if (suffix.includes('*')) continue; // tsc: at most one `*`
    if (
      specifier.length >= prefix.length + suffix.length &&
      specifier.startsWith(prefix) &&
      safeEndsWith(specifier, suffix)
    ) {
      const baseLen = prefix.length;
      const trailerLen = suffix.length;
      if (baseLen > bestBaseLen || (baseLen === bestBaseLen && trailerLen > bestTrailerLen)) {
        bestKey = key;
        bestStar = specifier.slice(prefix.length, specifier.length - suffix.length);
        bestBaseLen = baseLen;
        bestTrailerLen = trailerLen;
      }
    }
  }
  if (bestKey === null) return null;
  const target = paths[bestKey];
  if (target === undefined) return null;
  const targets = typeof target === 'string' ? [target] : target;
  return { targets, star: bestStar };
}

export function resolveAsFileOrDir(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  base: string,
  order: FileDirResolutionOrder = IMPORT_RESOLUTION,
): string | null {
  const baseStat = vfs.statSyncOrNull(base);
  const file = resolveAsFile(vfs, base, baseStat?.isFile === true, order);
  if (file !== null) return file;
  if (baseStat?.isDirectory) return resolveAsDirectory(vfs, pkgCache, base, order);
  return null;
}

function resolveAsFile(
  vfs: ModuleTree,
  base: string,
  baseIsFile: boolean,
  order: FileDirResolutionOrder = IMPORT_RESOLUTION,
): string | null {
  if (baseIsFile) return base;
  for (const ext of order.extensions) {
    const candidate = `${base}${ext}`;
    if (vfs.statSyncOrNull(candidate)?.isFile) return candidate;
  }
  return null;
}

function resolveIndex(
  vfs: ModuleTree,
  dir: string,
  order: FileDirResolutionOrder = IMPORT_RESOLUTION,
): string | null {
  for (const idx of order.indexFiles) {
    const candidate = joinPath(dir, idx);
    if (vfs.statSyncOrNull(candidate)?.isFile) return candidate;
  }
  return null;
}

function resolveAsDirectory(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  dir: string,
  order: FileDirResolutionOrder = IMPORT_RESOLUTION,
): string | null {
  const pkgPath = joinPath(dir, 'package.json');
  const pkg = readPackageJson(vfs, pkgCache, pkgPath, 'package');
  if (pkg !== null) {
    readWhole(pkg);
    const main = pickMainEntry(pkg, order.useModuleField);
    if (main) {
      const mainBase = joinPath(dir, main);
      const mainStat = vfs.statSyncOrNull(mainBase);
      const mainFile = resolveAsFile(vfs, mainBase, mainStat?.isFile === true, order);
      if (mainFile !== null) return mainFile;
      const mainIndex = resolveIndex(vfs, mainBase, order);
      if (mainIndex !== null) return mainIndex;
    }
  }
  return resolveIndex(vfs, dir, order);
}

function resolveBareSpecifier(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  specifier: string,
  fromDir: string,
  fromFile: string,
  esm: boolean,
  order: FileDirResolutionOrder,
  lookup?: Iterable<string>,
  answer?: { exported: boolean },
  behind: readonly string[] = [],
  asking?: PackageScopeRecord | null,
): string | null {
  // The asking package's own name, whatever directories `lookup` gives (Node `trySelf`).
  const self = resolveOwnName(vfs, pkgCache, specifier, fromDir, fromFile, esm, asking);
  if (self !== null) return self;
  const trailingDirectorySegment = hasTrailingDirectorySegment(specifier);
  const climbs = StringPrototypeIncludes(specifier, '/..');
  for (const nodeModulesDir of lookup ?? [...nodeModulesPaths(fromDir), ...atCwd(behind)]) {
    if (!climbs && !vfs.statSyncOrNull(nodeModulesDir)?.isDirectory) continue;
    const exported = resolvePackageExports(vfs, pkgCache, nodeModulesDir, specifier, fromFile, esm);
    if (exported !== null) {
      if (answer) answer.exported = true;
      return exported;
    }

    const candidate = joinPath(nodeModulesDir, specifier);
    const candidateStat = vfs.statSyncOrNull(candidate);
    if (!trailingDirectorySegment) {
      const file = resolveAsFile(vfs, candidate, candidateStat?.isFile === true, order);
      if (file !== null) return file;
    }
    if (candidateStat?.isDirectory) {
      const directory = resolveAsDirectory(vfs, pkgCache, candidate, order);
      if (directory !== null) return directory;
      // A `main` that names no file ends the search (Node `tryPackage`, `legacyMainResolve`).
      const pkgPath = joinPath(candidate, 'package.json');
      const pkg = readPackageJson(vfs, pkgCache, pkgPath, 'package') ?? {};
      const main = pickMainEntry(pkg, order.useModuleField);
      if (main && esm) return null;
      if (main) throw mainNotFound(joinPath(candidate, main), candidate, specifier);
    }
  }
  return null;
}

function hasTrailingDirectorySegment(specifier: string): boolean {
  return (
    safeEndsWith(specifier, '/') ||
    specifier === '.' ||
    specifier === '..' ||
    safeEndsWith(specifier, '/.') ||
    safeEndsWith(specifier, '/..')
  );
}

interface ParsedPackageRequest {
  readonly name: string;
  readonly subpath: string;
}

const PACKAGE_EXPORTS_PATTERN = /^((?:@[^/\\%]+\/)?[^./\\%][^/\\%]*)(\/.*)?$/;

function parsePackageRequest(specifier: string): ParsedPackageRequest | null {
  const match = PACKAGE_EXPORTS_PATTERN.exec(specifier);
  if (match === null) return null;
  const name = match[1];
  if (name === undefined) return null;
  return { name, subpath: `.${match[2] ?? ''}` };
}

/** A package asked for by its own name from inside it: its `exports`, before any `node_modules` (Node `trySelf`). */
function resolveOwnName(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  specifier: string,
  fromDir: string,
  fromFile: string,
  esm: boolean,
  asking?: PackageScopeRecord | null,
): string | null {
  const scope =
    asking === undefined ? packageAt(vfs, pkgCache, fromDir, esm ? 'import' : 'require') : asking;
  if (scope?.broken) throw scope.broken;
  if (scope && esm) readWhole(scope.pkg);
  const { name, exports } = scope?.pkg ?? {};
  if (!scope || typeof name !== 'string' || exports === undefined || exports === null) return null;
  // `require` compares the text; `import` reads a package name (`a/b` is none) first.
  if (specifier !== name && !specifier.startsWith(`${name}/`)) return null;
  if (esm && parsePackageRequest(specifier)?.name !== name) return null;
  const subpath = `.${specifier.slice(name.length)}`;
  return resolveExported(vfs, scope.dir, exports, specifier, subpath, esm, fromFile);
}

function resolvePackageExports(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  nodeModulesDir: string,
  specifier: string,
  fromFile: string,
  esm: boolean,
): string | null {
  const parsed = parsePackageRequest(specifier);
  if (parsed === null) return null;
  const pkgDir = joinPath(nodeModulesDir, parsed.name);
  const pkgJsonPath = joinPath(pkgDir, 'package.json');
  const importing = esm ? ` while importing "${specifier}" from ${fromFile}` : undefined;
  const pkg = readPackageJson(vfs, pkgCache, pkgJsonPath, 'package', importing);
  if (pkg === null) return null;
  readWhole(pkg);
  if (pkg.exports === undefined || pkg.exports === null) return null;

  const importedFrom = esm ? fromFile : null;
  return resolveExported(vfs, pkgDir, pkg.exports, specifier, parsed.subpath, esm, importedFrom);
}

function resolveExported(
  vfs: ModuleTree,
  pkgDir: string,
  exports: ExportsField,
  specifier: string,
  subpath: string,
  esm: boolean,
  importedFrom: string | null,
): string {
  const pkgJsonPath = joinPath(pkgDir, 'package.json');
  const target = resolveExports(exports, subpath, esm);
  if (target === null) {
    throw pathNotExported(subpath, pkgJsonPath, importedFrom);
  }

  const targetPath = targetAt(pkgDir, target);
  const exactTarget = resolveExactPackageTarget(vfs, targetPath);
  if (exactTarget !== null) return exactTarget;
  throw noTarget(vfs, targetPath, specifier, esm ? importedFrom : null);
}

/** `from`: `null` for `require`. */
function noTarget(vfs: ModuleTree, path: string, specifier: string, from: string | null): Error {
  return from === null
    ? new ModuleLoadError('MODULE_NOT_FOUND', specifier, `Cannot find module '${path}'`)
    : importFindsNone(path, from, path.endsWith('/') || vfs.statSyncOrNull(path)?.isDirectory);
}

/** A URL (a package-map target, an `import` URL): its file, never a legacy file-or-directory guess. */
function resolveExactPackageTarget(vfs: ModuleTree, targetPath: string): string | null {
  const isFile = !targetPath.endsWith('/') && vfs.statSyncOrNull(targetPath)?.isFile;
  return isFile ? targetPath : null;
}

/** A trailing slash stays: such a target is a directory. */
function targetAt(dir: string, target: string): string {
  const path = isAbsolute(target) ? normalizePath(target) : joinPath(dir, target);
  return target.endsWith('/') && path !== '/' ? `${path}/` : path;
}

/**
 * Resolve a `#name` specifier against the nearest enclosing `package.json`'s
 * `imports` field. Reuses the `exports` conditions.
 *
 * @returns absolute resolved path, or `null` if no match.
 */
function resolveImportsSpecifier(
  vfs: ModuleTree,
  pkgCache: PkgCache,
  specifier: string,
  fromDir: string,
  esm: boolean,
  order: FileDirResolutionOrder,
  fromFile: string,
): string | null {
  const scope = packageAt(vfs, pkgCache, fromDir, esm ? 'import' : 'require');
  if (scope === null) return null;
  if (scope.broken) throw scope.broken;
  readWhole(scope.pkg);
  const {
    dir,
    pkg: { imports },
  } = scope;
  const resolved = imports === undefined ? null : resolveImports(imports, specifier, esm);
  if (resolved === null) return null;
  // `imports` targets may be absolute, file-relative, or bare ("lodash").
  if (isRelativeSpecifier(resolved) || isAbsolute(resolved)) {
    const path = targetAt(dir, resolved);
    const target = resolveExactPackageTarget(vfs, path);
    if (target === null) throw noTarget(vfs, path, specifier, esm ? fromFile : null);
    return target;
  }
  // Bare specifier — recurse through the normal bare resolver.
  const found = resolveBareSpecifier(vfs, pkgCache, resolved, dir, fromFile, esm, order);
  if (found === null && esm) {
    throw importNotFound(vfs, pkgCache, resolved, fromFile, dir, joinPath(dir, 'package.json'));
  }
  return found;
}

function resolveImports(field: ExportsField, specifier: string, esm: boolean): string | null {
  if (field === null || typeof field !== 'object' || Array.isArray(field)) return null;
  return resolveMapKey(field as { [key: string]: ExportsField | null }, specifier, esm);
}

/** The target of `key`: its exact entry, else the best pattern; `null` = no entry, or a block (`null`). */
function resolveMapKey(
  obj: { [key: string]: ExportsField | null },
  key: string,
  esm: boolean,
): string | null {
  const direct = safeEndsWith(key, '/') ? undefined : obj[key];
  const target = direct === undefined ? findWildcard(obj, key) : direct;
  return target === undefined ? null : (resolveConditionTree(target, esm) ?? null);
}

function resolveExports(field: ExportsField, subpath: string, esm: boolean): string | null {
  if (typeof field === 'string') return subpath === '.' ? field : null;
  if (field === null || typeof field !== 'object') return null;

  const obj = field as { [key: string]: ExportsField | null };
  const keys = Object.keys(obj);
  const hasSubpaths = keys.some((k) => k.startsWith('.'));

  if (hasSubpaths) return resolveMapKey(obj, subpath, esm);
  if (subpath !== '.') return null;
  return resolveConditionTree(field, esm) ?? null;
}

/** `undefined` = no condition matched, the next one is tried; `null` = a block, nothing after it is. */
function resolveConditionTree(node: ExportsField, esm: boolean): string | null | undefined {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    let last = node.length === 0 ? null : undefined;
    for (const item of node) {
      const r = resolveConditionTree(item, esm);
      if (typeof r === 'string') return r;
      if (r === null) last = null;
    }
    return last;
  }
  if (node === null || typeof node !== 'object') return null;
  const conditions = activeConditions(esm);
  const conditional = node as Record<string, ExportsField | null>;
  // Node walks conditional-object keys in declaration order. `conditions` is a
  // membership set, not a priority list: an earlier `default` intentionally
  // shadows a later `module-sync`, and import/require use this same chokepoint.
  for (const cond of Object.keys(conditional)) {
    if (!conditions.includes(cond)) continue;
    const sub = conditional[cond];
    const r = sub === undefined ? undefined : resolveConditionTree(sub, esm);
    if (r !== undefined) return r;
  }
  return undefined;
}

/**
 * Resolve a `*`-pattern key against `subpath`, picking the MOST-SPECIFIC match
 * per Node's `PACKAGE_IMPORTS_EXPORTS_RESOLVE` (not first-by-insertion-order):
 * longest pattern base (before `*`) wins, ties broken on longest trailer (after
 * `*`). effect@4 declares a catch-all `./*` alongside more-specific null blocks
 * (`./internal/*`); a first-match scan would leak `effect/internal/x` through
 * `./*` instead of letting the block deny it.
 *
 * A winning target of `null`/`undefined` is a deliberate BLOCK: return `null`
 * so the caller throws `ERR_PACKAGE_PATH_NOT_EXPORTED`, never falling through to a
 * less-specific non-null pattern.
 *
 * @returns `undefined` = no pattern matched (vs blocked); substituted target
 * when a non-null pattern wins; `null` when the winner is a block.
 */
function findWildcard(
  obj: { [key: string]: ExportsField | null },
  subpath: string,
): ExportsField | null | undefined {
  let bestKey: string | null = null;
  let bestStar = '';
  let bestBaseLen = -1;
  let bestTrailerLen = -1;
  for (const key of Object.keys(obj)) {
    if (!key.includes('*')) continue;
    const [prefix, suffix] = key.split('*');
    if (prefix === undefined || suffix === undefined) continue;
    // Matches when subpath carries prefix+suffix and at least one character for `*`.
    if (
      subpath.length > prefix.length + suffix.length &&
      subpath.startsWith(prefix) &&
      safeEndsWith(subpath, suffix)
    ) {
      // Specificity: longer base wins, tie → longer trailer.
      if (
        prefix.length > bestBaseLen ||
        (prefix.length === bestBaseLen && suffix.length > bestTrailerLen)
      ) {
        bestKey = key;
        bestStar = subpath.slice(prefix.length, subpath.length - suffix.length);
        bestBaseLen = prefix.length;
        bestTrailerLen = suffix.length;
      }
    }
  }
  if (bestKey === null) return undefined;
  const tmpl = obj[bestKey];
  if (tmpl === undefined || tmpl === null) return null;
  return substituteStar(tmpl, bestStar);
}
