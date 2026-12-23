import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { twinEntrySource } from './lightningcss-twin.ts';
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

/**
 * The files Node strips the types of; it has no format for `.tsx` and `.jsx`. Under
 * `--no-strip-types` they are any file of an unmapped extension.
 */
const TYPESCRIPT_EXTENSIONS = ['.ts', '.mts', '.cts'] as const;

export function isTypeScriptFile(filePath: string): boolean {
  if (nodeStartupOptions().typeScript === false) return false;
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
  /** Query and hash the module was imported with: its URL has them, its path does not. */
  readonly suffix?: string;
  /**
   * The module's own URL when that is not its path's file URL (`node -e`'s `[eval1]`); equal to `id`
   * for a module that is no file (`virtual:x` of a hook).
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
  /**
   * Set on a module `import` loaded under hooks; true for CommonJS text a load hook gave in the
   * file's place: its `require` is `import`'s.
   */
  readonly hooked?: boolean;
  /** `source` is TypeScript as the file has it: `typescript-source.ts` strips it. */
  readonly typescript?: boolean;
  /** A stripped TypeScript file's text as written. */
  readonly written?: string;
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

export function moduleUrl({ id, suffix = '', url }: ResolvedModule): string {
  return url ?? fileURLFromResolvedPath(id).href + suffix;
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
  const typescript = isTypeScriptFile(filePath);
  let source = raw;
  if (!typescript && kind === 'cjs') source = withoutShebang(kept);
  else if (!typescript && kind === 'esm') source = compiledSource;
  return {
    id: filePath,
    twinCandidate,
    kind,
    source: scope ? twinEntrySource(scope, filePath, source, twinHook) : source,
    packageRoot: scope ? scope.dir : null,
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
): ModuleKind {
  if (safeEndsWith(filePath, '.json')) return 'json';
  for (let index = 0; index < TEXT_EXTENSIONS.length; index += 1) {
    if (safeEndsWith(filePath, TEXT_EXTENSIONS[index] as string)) return 'text';
  }
  if (safeEndsWith(filePath, '.mjs')) return 'esm';
  if (safeEndsWith(filePath, '.cjs')) return 'cjs';
  if (safeEndsWith(filePath, '.js')) return detectJavaScriptKind(scopeType, source, true);
  if (isTypeScriptFile(filePath)) {
    if (scopeType === 'module' ? !safeEndsWith(filePath, '.cts') : safeEndsWith(filePath, '.mts'))
      return 'esm';
    if (safeEndsWith(filePath, '.cts')) return 'cjs';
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

const MAPPED_EXTENSIONS = ['.json', ...TEXT_EXTENSIONS, '.mjs', '.cjs', '.js', '.node'] as const;

/**
 * A file whose format Node takes from how it is reached (no extension, `.wasm`, `.foo`): `require`
 * sends it through the `.js` hook with syntax detection.
 */
export function hasUnmappedExtension(filePath: string): boolean {
  for (let index = 0; index < MAPPED_EXTENSIONS.length; index += 1) {
    if (safeEndsWith(filePath, MAPPED_EXTENSIONS[index] as string)) return false;
  }
  return !isTypeScriptFile(filePath);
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
