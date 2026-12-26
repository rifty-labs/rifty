import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import type { CjsAnalysis } from './cjs-source-rewrite.ts';
import { twinEntrySource } from './lightningcss-twin.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';
import type { TwinSubstitutionHook } from './twin-substitution.ts';
import { tscTwinSource } from './typescript-twin.ts';

const safeReflectApply = Reflect.apply.bind(Reflect);
const stringEndsWithPrimordial = String.prototype.endsWith;
const stringCharCodeAt = String.prototype.charCodeAt;
const stringSlice = String.prototype.slice;
const utf8KeepingBom = new TextDecoder('utf-8', { ignoreBOM: true });

export function safeEndsWith(value: string, suffix: string): boolean {
  return safeReflectApply(stringEndsWithPrimordial, value, [suffix]) as boolean;
}

/** The files Node strips the types of; it has no format for `.tsx` and `.jsx`. */
const TYPESCRIPT_EXTENSIONS = ['.ts', '.mts', '.cts'] as const;

export function isTypeScriptFile(filePath: string): boolean {
  for (let index = 0; index < TYPESCRIPT_EXTENSIONS.length; index += 1) {
    if (safeEndsWith(filePath, TYPESCRIPT_EXTENSIONS[index] as string)) return true;
  }
  return false;
}

/** `wasm`: Node's WebAssembly format; `unknown`: an extension `import` refuses. Import-time gaps. */
export type ModuleKind =
  | 'cjs'
  | 'esm'
  | 'json'
  | 'builtin'
  | 'text'
  | 'wasm'
  | 'unknown'
  // A `.ts` outside a `"type"`: CommonJS or ES module by its text once the types are stripped.
  | 'typescript';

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

export const isTextFile = (path: string): boolean =>
  TEXT_EXTENSIONS.some((extension) => path.endsWith(extension));

export interface ResolvedModule {
  readonly id: string;
  readonly kind: ModuleKind;
  readonly source: string;
  /** Query and hash of an ES module `import`ed under hooks: its URL has them, its path does not. */
  readonly suffix?: string;
  /**
   * The module's own URL when that is not its path's file URL (`node -e`'s `[eval1]`, a query); equal
   * to `id` for a module that is no file (`virtual:x` of a hook).
   */
  readonly url?: string;
  /** The directory of the package the resolved file belongs to (for `__dirname` etc.). */
  readonly packageRoot: string | null;
  /** Matched paths and their redirects must go through the hook on every require. */
  readonly twinCandidate?: boolean;
  /**
   * `require`'s CommonJS read of a file `import` reads as ES module (an unmapped extension under
   * `"type": "module"`): Node keeps the two module instances apart.
   */
  readonly besideImport?: boolean;
  /** The nearest package's `type`. */
  readonly packageType?: string | undefined;
  /** `source` is TypeScript as the file has it: `typescript-source.ts` strips it. */
  readonly typescript?: boolean;
  /** A stripped TypeScript file's text as written. */
  readonly written?: string;
  /**
   * Set on a module `import` loaded under hooks; true for CommonJS text a load hook gave in the
   * file's place.
   */
  readonly hooked?: boolean;
  /** `compileCjsSource`'s analysis of exactly {@link source}, computed ahead ({@link ModuleAnalysis}). */
  readonly analysis?: CjsAnalysis;
}

/**
 * The loader's analyses of a file's bytes, computed ahead (ADR-0572 Corrections 2026-12-21): each a
 * function of the bytes alone, so it holds wherever those bytes are read.
 */
export interface ModuleAnalysis {
  /** {@link detectSyntax} of its text (a `.js`). */
  readonly syntax?: 'cjs' | 'esm';
  /** `compileCjsSource`'s; absent where it throws. */
  readonly cjs?: CjsAnalysis;
}
/**
 * The analysis of the text a read just returned, if computed ahead: `bytes` as read from the real
 * path `path`, asked in the read's own step (no code runs between them).
 */
export type ModuleAnalysisLookup = (bytes: Uint8Array, path: string) => ModuleAnalysis | undefined;

const withoutShebang = (text: string): string =>
  text.charCodeAt(0) === 0x23 && text.charCodeAt(1) === 0x21
    ? text.replace(/^#![^\n\r\u2028\u2029]*/, '')
    : text;

/** A file's texts: `raw` without a BOM, `compiled` that without a shebang (ESM, detection), `cjs` the BOM kept (so `\uFEFF#!` is a SyntaxError). */
export function moduleTexts(bytes: Uint8Array): { raw: string; compiled: string; cjs: string } {
  const kept = utf8KeepingBom.decode(bytes);
  const raw = kept.charCodeAt(0) === 0xfeff ? kept.slice(1) : kept;
  return { raw, compiled: withoutShebang(raw), cjs: withoutShebang(kept) };
}

/** One instance per URL (Node): what the registry and a graph know an ES module by. */
export function moduleKey({ id, suffix }: ResolvedModule): string {
  return suffix === undefined ? id : `${id}\0${suffix}`;
}

/** Drops `id`'s entries, those of its URLs with a query or hash included. */
export function deleteInstances(
  entries: { keys(): Iterable<string>; delete(key: string): boolean },
  id: string,
): void {
  entries.delete(id);
  for (const key of entries.keys()) if (key.startsWith(`${id}\0`)) entries.delete(key);
}

export interface PackageScopeRecord {
  readonly dir: string;
  readonly pkg: {
    readonly name?: string;
    readonly type?: string;
  };
}

/** Undefined when the path still names its import job and no twin can redirect it. */
export function readWarmImport(
  vfs: LinkResolvingFsSync,
  path: string,
  findScope: (filePath: string) => PackageScopeRecord | null,
  twinHook?: TwinSubstitutionHook,
  precomputed?: ModuleAnalysisLookup,
): ResolvedModule | undefined {
  // A memoized spelling can disappear or become a link.
  const real = vfs.statReal(path);
  let matched: PackageScopeRecord | undefined;
  if (real.stat?.isFile && real.path === path) {
    if (!twinHook) return;
    const scope = findScope(path);
    if (!scope || !twinHook.matches(path, scope.pkg.name)) return;
    matched = scope;
  }
  return readResolvedModule(vfs, path, findScope, twinHook, 'import', false, precomputed, matched);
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
  precomputed?: ModuleAnalysisLookup,
  matchedScope?: PackageScopeRecord,
): ResolvedModule {
  // The module is its real path: its id, file name and URL, its deps' base.
  const { bytes, path: filePath } = vfs.readFileReal(resolvedPath);
  // Before any other read: no code runs between the read and its lookup.
  const known = precomputed?.(bytes, filePath);
  // A warm job already checked this scope. A changed real path gets its own check.
  const scope = filePath === resolvedPath && matchedScope ? matchedScope : findScope(filePath);
  // Module format follows the nearest scope. Type markers inherit package ownership.
  let owner = scope;
  let twinCandidate = redirected;
  let target: string | undefined;
  while (
    !redirected &&
    owner &&
    twinHook &&
    (owner === matchedScope || twinHook.matches(filePath, owner.pkg.name))
  ) {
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
    return readResolvedModule(vfs, target, findScope, twinHook, route, true, precomputed);
  }
  // CJS keeps a BOM. JSON, ESM and TypeScript strip it.
  const { raw, compiled, cjs } = moduleTexts(bytes);
  const kind = detectKind(filePath, scope?.pkg.type, compiled, bytes, route, known?.syntax);
  const typescript = isTypeScriptFile(filePath);
  const text = typescript ? raw : kind === 'cjs' ? cjs : kind === 'esm' ? compiled : raw;
  const source = scope
    ? (tscTwinSource(scope, filePath, twinHook) ?? twinEntrySource(scope, filePath, text, twinHook))
    : text;
  return {
    id: filePath,
    twinCandidate,
    kind,
    source,
    packageRoot: scope ? scope.dir : null,
    ...(kind === 'cjs' && source === cjs && known?.cjs !== undefined && { analysis: known.cjs }),
    ...(kind === 'cjs' &&
      route === 'require' &&
      scope?.pkg.type === 'module' &&
      hasUnmappedExtension(filePath) && { besideImport: true }),
    packageType: scope?.pkg.type,
    ...(typescript && { typescript }),
  };
}

function detectKind(
  filePath: string,
  scopeType: string | undefined,
  source: string,
  bytes: Uint8Array,
  route: ModuleRoute,
  known: 'cjs' | 'esm' | undefined,
): ModuleKind {
  if (safeEndsWith(filePath, '.json')) return 'json';
  for (let index = 0; index < TEXT_EXTENSIONS.length; index += 1) {
    if (safeEndsWith(filePath, TEXT_EXTENSIONS[index] as string)) return 'text';
  }
  if (safeEndsWith(filePath, '.mjs') || safeEndsWith(filePath, '.mts')) return 'esm';
  if (safeEndsWith(filePath, '.cjs') || safeEndsWith(filePath, '.cts')) return 'cjs';
  if (safeEndsWith(filePath, '.js')) return detectJavaScriptKind(scopeType, source, true, known);
  if (safeEndsWith(filePath, '.ts')) {
    if (scopeType === 'module') return 'esm';
    return scopeType === 'commonjs' ? 'cjs' : 'typescript';
  }
  // Native addons dispatch by their hook.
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
  '.node',
  ...TYPESCRIPT_EXTENSIONS,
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
export function nodeExtname(filePath: string): string {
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

/** The format Node's `.js` handler names to `_compile`; undefined: by the text's syntax. */
export function formatOf({
  id,
  kind,
  packageType,
  typescript,
}: ResolvedModule): string | undefined {
  if (typescript) {
    if (kind === 'typescript') return kind;
    return kind === 'esm' ? 'module-typescript' : 'commonjs-typescript';
  }
  if (safeEndsWith(id, '.cjs')) return 'commonjs';
  if (safeEndsWith(id, '.mjs')) return 'module';
  if (!safeEndsWith(id, '.js')) return undefined;
  return packageType === 'commonjs' || packageType === 'module' ? packageType : undefined;
}
