import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import { twinEntrySource } from './lightningcss-twin.ts';
import {
  type CompiledEsmHit,
  hasImmutablePreparedCjs,
  isImmutablePreparedPath,
  isStartTraceEnabled,
  lookupPreparedModuleMeta,
  lookupValidatedPreparedEsm,
  reportPreparedModuleMeta,
  startTraceStats,
} from './prepared-cache.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';
import type { TwinSubstitutionHook } from './twin-substitution.ts';

const safeReflectApply = Reflect.apply.bind(Reflect);
const stringEndsWithPrimordial = String.prototype.endsWith;
const stringCharCodeAt = String.prototype.charCodeAt;
const stringSlice = String.prototype.slice;
const utf8KeepingBom = new TextDecoder('utf-8', { ignoreBOM: true });

function safeEndsWith(value: string, suffix: string): boolean {
  return safeReflectApply(stringEndsWithPrimordial, value, [suffix]) as boolean;
}

/** `wasm`: Node's WebAssembly format; `unknown`: an extension `import` refuses. Import-time gaps. */
export type ModuleKind = 'cjs' | 'esm' | 'json' | 'builtin' | 'text' | 'wasm' | 'unknown';

/**
 * Which Node loader reaches the file: its format rules differ for an extension Node does not map
 * (`esm/get_format.js`, `cjs/loader.js` `.js` handler, `run_main.js` `shouldUseESMLoader`).
 */
export type ModuleRoute = 'import' | 'require' | 'main';

// Non-JS assets imported as TEXT (ADR-0067): `import s from "./f.txt"` binds the
// default to raw file contents (esbuild/Bun text-loader behaviour). Only matched
// on explicit-extension imports — Node never resolves these, so it's additive,
// not a parity regression. opencode imports `.txt`/`.sql`/`.md`/`.prompt`.
const TEXT_EXTENSIONS = ['.txt', '.sql', '.md', '.prompt'] as const;

export interface ResolvedModule {
  readonly id: string;
  readonly kind: ModuleKind;
  readonly source: string;
  /** The directory of the package the resolved file belongs to (for `__dirname` etc.). */
  readonly packageRoot: string | null;
  /** Matched paths and their redirects must go through the hook on every require. */
  readonly twinCandidate?: boolean;
  /**
   * `require`'s CommonJS read of a file `import` reads as ES module (an unmapped extension under
   * `"type": "module"`): Node keeps the two module instances apart.
   */
  readonly besideImport?: boolean;
  /** Pre-compiled ESM hit from the cross-Worker prepared module cache (freshness-verified). */
  readonly preparedEsmHit?: CompiledEsmHit;
}

export interface PackageScopeRecord {
  readonly dir: string;
  readonly pkg: {
    readonly name?: string;
    readonly type?: string;
  };
}

/**
 * Reads a resolved VFS file path into a classified {@link ResolvedModule}:
 * follows symlinks to its real path, resolves package scope and any twin
 * substitution redirect/wrapper, applies format-specific BOM/shebang handling,
 * and classifies the module kind.
 */
export function readResolvedModule(
  vfs: LinkResolvingFsSync,
  resolvedPath: string,
  findScope: (filePath: string) => PackageScopeRecord | null,
  twinHook?: TwinSubstitutionHook,
  route: ModuleRoute = 'require',
  redirected = false,
): ResolvedModule {
  const tracing = isStartTraceEnabled();
  const t0 = tracing ? performance.now() : 0;
  // Fast-path 1: pre-compiled, freshness-verified ESM module (e.g. 11 MB pnpm.mjs / worker.js).
  // Skips reading megabytes over Sync-RPC and UTF-8 decoding.
  if (!redirected && (route === 'import' || route === 'main')) {
    const esmHit = lookupValidatedPreparedEsm(resolvedPath);
    if (esmHit !== null) {
      if (tracing) {
        startTraceStats().readHits++;
        startTraceStats().readMs += performance.now() - t0;
      }
      return {
        id: esmHit.id,
        twinCandidate: false,
        kind: 'esm',
        source: '',
        packageRoot: esmHit.packageRoot,
        preparedEsmHit: esmHit,
      };
    }
  }
  // Fast-path 2: immutable npm CJS module whose outer factory is already compiled in this Worker.
  if (
    !redirected &&
    route === 'require' &&
    isImmutablePreparedPath(resolvedPath) &&
    hasImmutablePreparedCjs(resolvedPath)
  ) {
    const meta = lookupPreparedModuleMeta(resolvedPath);
    if (meta !== undefined && meta.kind === 'cjs') {
      if (tracing) {
        startTraceStats().readHits++;
        startTraceStats().readMs += performance.now() - t0;
      }
      return {
        id: resolvedPath,
        twinCandidate: false,
        kind: 'cjs',
        source: '',
        packageRoot: meta.packageRoot,
      };
    }
  }
  if (tracing) startTraceStats().readMisses++;
  // The module is its real path: its id, file name and URL, its deps' base.
  const { bytes, path: filePath } = vfs.readFileReal(resolvedPath);
  const scope = findScope(filePath);
  // Module format follows the nearest scope. Type markers inherit package ownership.
  let owner = scope;
  let twinCandidate = redirected;
  let target: string | undefined;
  while (!redirected && owner && twinHook?.matches(filePath, owner.pkg.name)) {
    twinCandidate = true;
    if (
      owner.dir === '/' ||
      owner.pkg.name !== undefined ||
      (owner.pkg.type !== 'module' && owner.pkg.type !== 'commonjs')
    ) {
      target = twinHook.redirect(filePath, owner, bytes);
      break;
    }
    owner = findScope(owner.dir);
  }
  if (target !== undefined) {
    return readResolvedModule(vfs, target, findScope, twinHook, route, true);
  }
  // CJS keeps a BOM (so `\uFEFF#!` is a SyntaxError). JSON and ESM strip it.
  const kept = utf8KeepingBom.decode(bytes);
  const raw = kept.charCodeAt(0) === 0xfeff ? kept.slice(1) : kept;
  const withoutShebang = (text: string) =>
    text.charCodeAt(0) === 0x23 && text.charCodeAt(1) === 0x21
      ? text.replace(/^#![^\n]*/, '')
      : text;
  const compiledSource = withoutShebang(raw);
  const kind = detectKind(filePath, scope?.pkg.type, compiledSource, bytes, route);
  const source = kind === 'cjs' ? withoutShebang(kept) : kind === 'esm' ? compiledSource : raw;
  const packageRoot = scope ? scope.dir : null;
  if (
    !redirected &&
    !twinCandidate &&
    filePath === resolvedPath &&
    isImmutablePreparedPath(filePath)
  ) {
    reportPreparedModuleMeta(filePath, kind, packageRoot);
  }
  if (tracing) startTraceStats().readMs += performance.now() - t0;
  return {
    id: filePath,
    twinCandidate,
    kind,
    source: scope ? twinEntrySource(scope, filePath, source, twinHook) : source,
    packageRoot,
    ...(kind === 'cjs' &&
      route === 'require' &&
      scope?.pkg.type === 'module' &&
      hasUnmappedExtension(filePath) && { besideImport: true }),
  };
}

function detectKind(
  filePath: string,
  scopeType: string | undefined,
  source: string,
  bytes: Uint8Array,
  route: ModuleRoute,
): ModuleKind {
  if (safeEndsWith(filePath, '.json')) return 'json';
  for (let index = 0; index < TEXT_EXTENSIONS.length; index += 1) {
    if (safeEndsWith(filePath, TEXT_EXTENSIONS[index] as string)) return 'text';
  }
  if (safeEndsWith(filePath, '.mjs')) return 'esm';
  if (safeEndsWith(filePath, '.cjs')) return 'cjs';
  if (
    safeEndsWith(filePath, '.js') ||
    safeEndsWith(filePath, '.ts') ||
    safeEndsWith(filePath, '.tsx') ||
    safeEndsWith(filePath, '.jsx')
  ) {
    // `.ts`/`.tsx`/`.jsx` mirror the `.js` branch (ADR-0053): ESM under a `type:module`
    // scope, else CJS — as a TS-aware Node loader classifies by package scope.
    // `scopeType` is the SAME findPackageScope result readResolvedModule computed.
    return detectJavaScriptKind(scopeType, source, safeEndsWith(filePath, '.js'));
  }
  // Native addons dispatch by their hook; `.mts`/`.cts` stay CommonJS (TypeScript gap).
  if (!hasUnmappedExtension(filePath)) return 'cjs';
  // `run_main.js`: a `.wasm` main always takes the ES module loader.
  if (safeEndsWith(filePath, '.wasm') && route !== 'require') return 'wasm';
  const imported = (): ModuleKind => {
    if (nodeExtname(filePath) !== '') return 'unknown';
    if (scopeType === 'commonjs') return 'cjs';
    if (isWasmBinary(bytes)) return 'wasm';
    return scopeType === 'module' ? 'esm' : detectJavaScriptKind(undefined, source, true);
  };
  if (route === 'import' || (route === 'main' && scopeType === 'module')) return imported();
  // Node's CommonJS `.js` handler: no package type for an unmapped extension, syntax detection.
  const required = detectJavaScriptKind(undefined, source, true);
  // A main detected as ESM goes on to the ES module loader (`loadESMFromCJS`).
  return route === 'main' && required === 'esm' ? imported() : required;
}

const MAPPED_EXTENSIONS = [
  '.json',
  ...TEXT_EXTENSIONS,
  '.mjs',
  '.cjs',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.node',
  '.mts',
  '.cts',
] as const;

/**
 * A file whose format Node takes from how it is reached (no extension, `.wasm`, `.foo`): `require`
 * sends it through the `.js` hook with syntax detection.
 */
export function hasUnmappedExtension(filePath: string): boolean {
  for (let index = 0; index < MAPPED_EXTENSIONS.length; index += 1) {
    if (safeEndsWith(filePath, MAPPED_EXTENSIONS[index] as string)) return false;
  }
  return true;
}

/** Node `esm/get_format.js` `extname`: from the last basename dot; none for a leading one. */
function nodeExtname(filePath: string): string {
  const charAt = (index: number) => safeReflectApply(stringCharCodeAt, filePath, [index]) as number;
  for (let index = filePath.length - 1; index > 0; index -= 1) {
    const code = charAt(index);
    if (code === 0x2f) return '';
    if (code === 0x2e) {
      return charAt(index - 1) === 0x2f
        ? ''
        : (safeReflectApply(stringSlice, filePath, [index]) as string);
    }
  }
  return '';
}

/** Node `getFormatOfExtensionlessFile`: the WebAssembly magic `\0asm`. */
function isWasmBinary(bytes: Uint8Array): boolean {
  return bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d;
}
