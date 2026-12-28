import { NotImplementedError, primordials } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { dirname, joinPath } from '@riftydev/vfs/internal';
import {
  type ModuleBinding,
  type ModuleInstance,
  type NodeModule,
  createNodeModule,
  isLoaderBuiltin,
} from '../builtins/module.ts';
import pathModule from '../builtins/path.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { callNoting, callPlainly } from '../internal/throw-place.ts';
import { CJS_CACHE_MISS, runningEsmText, tryLoadCachedCjs } from './cjs-cache.ts';
import { type CjsExtensions, type CjsLoaderDeps, type CjsRequire, compiledCjs } from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import type { EsmLoaderDeps } from './esm-job-types.ts';
import { requireEsm } from './esm-job.ts';
import type { CjsModule, ModuleRegistry } from './registry.ts';
import {
  baseDirectories,
  conditionsOf,
  isLookedUpBesideParent,
  lookupOf,
  pathsOf,
  resolvedId,
} from './require-resolve.ts';
import type { ResolvedModule } from './resolved-module-read.ts';
import { withConditions } from './resolver-profile.ts';
import { type Resolver, isRelativeSpecifier } from './resolver.ts';

const { ReflectApply } = primordials;

/** One loader generation's tables and entry points, as `node:module`'s defaults need them. */
export interface LoaderModuleSeams {
  readonly vfs: FsSync;
  readonly resolver: Resolver;
  readonly registry: ModuleRegistry;
  readonly cache: Record<string, CjsModule>;
  readonly extensions: CjsExtensions;
  detachedRequire(from: string): CjsRequire;
  loadBuiltin(id: string): Record<string, unknown>;
  /** The loader's deps, read at call time (they are built after the Module function). */
  deps(): CjsLoaderDeps & EsmLoaderDeps;
  /** Node `_load(file, null, true)`: `file` becomes the process's main module. */
  loadMain(file: string): unknown;
  importMain(file: string): boolean;
  /** Node `loadESMFromCJS` of the process's main `module`: imports it, else false. */
  importCompiledMain(module: ModuleInstance, compiled: ResolvedModule): boolean;
  /** `_compile`'s text of a TypeScript `format`: its JavaScript and whether that is ES module text. */
  readTypeScript(source: string, filename: string, format: string): ResolvedModule;
  /** Whether Node would compile `text`, given without a format, as an ES module. */
  isEsmText(text: string, module: object): boolean;
  syncBuiltinESMExports(): void;
  readonly registerHooks: ModuleBinding['registerHooks'];
  readonly hooked: NonNullable<ModuleBinding['hooked']>;
}

/** This generation's `require('node:module')`: Node's `Module` over the loader's own records. */
export function createLoaderModule(seams: LoaderModuleSeams): NodeModule {
  const { stats } = seams.resolver;
  const nodeModule = createNodeModule({
    cache: seams.cache,
    extensions: seams.extensions,
    createRequire: seams.detachedRequire,
    stats,
    resolveFilename: (request, parent, options) =>
      resolveModuleFilename(seams, request, parent, options),
    load(filename, parent, isMain) {
      if (filename.startsWith('node:') || isLoaderBuiltin(filename)) {
        // Node's `_load` reads `_cache` before a scheme-less builtin.
        if (!filename.startsWith('node:') && seams.cache[filename] !== undefined) {
          throw new NotImplementedError(
            'module._cache',
            `${filename}: a Module._cache entry under a builtin name is not read`,
          );
        }
        // The resolver's builtin classification: an unknown `node:` id throws as `require` does.
        const target = seams.resolver.resolvePath(filename, {
          fromFile: fileOf(parent),
          esm: false,
        });
        if (target.kind === 'builtin') return seams.loadBuiltin(target.id);
      }
      const owner = parent as CjsModule | undefined;
      // A patched `_resolveFilename` may answer a relative path: Node reads it from the cwd.
      const file = pathModule.resolve(filename);
      const cached = tryLoadCachedCjs(file, seams.registry, seams.cache, owner);
      if (cached !== CJS_CACHE_MISS) return cached;
      if (isMain) return seams.loadMain(file);
      return seams.deps().loadSync(seams.resolver.readResolved(file), owner);
    },
    compile: function (this: ModuleInstance, content: string, filename: string, format?: unknown) {
      if (!(this instanceof nodeModule.Module)) {
        throw new NotImplementedError('module.prototype._compile', 'the receiver is not a Module');
      }
      let text = content;
      let esmText = format === 'module';
      if (
        format === 'typescript' ||
        format === 'commonjs-typescript' ||
        format === 'module-typescript'
      ) {
        const read = seams.readTypeScript(content, filename, format);
        text = read.source;
        esmText = read.kind === 'esm';
      } else if (format !== 'module' && format !== 'commonjs')
        esmText = seams.isEsmText(content, this);
      if (esmText) {
        const esm: ResolvedModule = {
          id: pathModule.resolve(filename),
          kind: 'esm',
          source: text.replace(/^\uFEFF?(?:#!.*)?/, ''),
          packageRoot: null,
        };
        if (seams.importCompiledMain(this, esm)) return undefined;
        // `Module._cache` keeps the file's CommonJS record, the ES module takes the name in the
        // registry (Node: two caches), unless an `import` of the CommonJS one holds it.
        const held = seams.registry.get(esm.id);
        if (held?.cjsNamespace !== undefined) {
          this.exports = held.exports;
          return undefined;
        }
        if (held?.kind !== 'esm') seams.registry.invalidate(esm.id);
        runningEsmText.add(this);
        try {
          this.exports = requireEsm(esm, { ...seams.deps() });
        } finally {
          runningEsmText.delete(this);
        }
        return undefined;
      }
      const script = text.replace(/^#!.*/, '');
      const [run, self, ...args] = compiledCjs(this as CjsModule, script, filename, seams.deps());
      stats.begin();
      const result = callPlainly() ? ReflectApply(run, self, args) : callNoting(run, self, ...args);
      stats.end();
      return result;
    },
    importMain: seams.importMain,
    syncBuiltinESMExports: seams.syncBuiltinESMExports,
    registerHooks: seams.registerHooks,
    hooked: seams.hooked,
  });
  return nodeModule;
}

function fileOf(parent: ModuleInstance | null | undefined): string {
  return ownFile(parent?.filename) ?? joinPath(getProcessCwd(), '[module]');
}

/** A parent's `filename` as Node reads it: absent when empty, taken from the cwd when relative. */
function ownFile(own: unknown): string | undefined {
  return typeof own === 'string' && own !== '' ? pathModule.resolve(own) : undefined;
}

/**
 * Node `_resolveFilename` past builtins, through rifty's resolver from one file. A relative
 * request resolves from the parent's file (Node: its directory when the parent has an `id` and
 * a `filename`, else the cwd), an absolute one as is, a `#` import from the parent's file, a bare
 * one in the parent's `paths`, wherever they lead.
 * `options.paths` replaces the parent for a relative or bare request.
 */
function resolveModuleFilename(
  seams: LoaderModuleSeams,
  request: string,
  parent: ModuleInstance | undefined,
  options: unknown,
): string {
  const { resolver, vfs } = seams;
  const conditions = conditionsOf(options);
  if (conditions)
    return withConditions(conditions, () =>
      resolveModuleFilename(seams, request, parent, pathsOf(options)),
    );
  const lookup = lookupOf(request, options);
  const own = dataFilename(parent);
  if (own === GETTER || (own != null && typeof own !== 'string')) {
    throw new NotImplementedError(
      'module._resolveFilename',
      `${request}: the parent's filename is not a string, or is behind a getter`,
    );
  }
  const file = ownFile(own);
  // The resolver searches from a directory `fromFile`; Node from a filename's parent directory.
  const anchor =
    file !== undefined && vfs.statSyncOrNull(file)?.isDirectory === true
      ? joinPath(dirname(file), '[module]')
      : file;
  // `..x` is bare to the resolver.
  const relative = isLookedUpBesideParent(request);
  const spelled = relative && !isRelativeSpecifier(request) ? `./${request}` : request;
  const cwd = joinPath(getProcessCwd(), '[module]');
  // Without a filename only a REPL is in a package, the cwd's; a preload finds its name, not its `imports`.
  const imports = request[0] === '#';
  const inCwd =
    relative || parent?.id === '<repl>' || (parent?.id === 'internal/preload' && !imports);
  const fallback = inCwd ? cwd : IN_NO_PACKAGE;
  const from = anchor !== undefined && (parent?.id || !relative) ? anchor : fallback;
  // The resolver reads them for a relative or bare request only.
  const dirs = lookup ?? (relative ? undefined : parentPaths(parent));
  try {
    return resolvedId(resolver, spelled, from, dirs);
  } catch (error) {
    if (!(error instanceof ModuleLoadError) || error.specifier !== spelled) throw error;
    const nowhere = from === IN_NO_PACKAGE;
    // Without a filename Node looks a `#` request up as any name; other errors here say what is missing.
    if (!error.requireStack && !(nowhere && imports)) throw error;
    // Node's report of a miss names a parent by its filename, else its id, as they are.
    const stack = parent ? [(parent.filename || parent.id) as string] : [];
    const head = `Cannot find module '${request}'`;
    throw new ModuleLoadError(
      'MODULE_NOT_FOUND',
      error.specifier,
      parent ? `${head}\nRequire stack:\n- ${stack.join()}` : head,
      nowhere ? undefined : error.importer,
      stack,
    );
  }
}

/** A package scope ends at `node_modules`. */
const IN_NO_PACKAGE = '/node_modules/[module]';

function parentPaths(parent: ModuleInstance | undefined): Iterable<string> {
  const paths: unknown = parent?.paths;
  return baseDirectories(Array.isArray(paths) ? paths : []);
}

const GETTER = Symbol('getter');

/** A parent's `filename` data property, read once; {@link GETTER} for an accessor (Node reads it a path-dependent number of times). */
function dataFilename(parent: unknown): unknown {
  if (parent == null) return undefined;
  for (let o: object | null = Object(parent); o !== null; o = Reflect.getPrototypeOf(o)) {
    const own = Reflect.getOwnPropertyDescriptor(o, 'filename');
    if (own) return Object.hasOwn(own, 'value') ? own.value : GETTER;
  }
  return undefined;
}
