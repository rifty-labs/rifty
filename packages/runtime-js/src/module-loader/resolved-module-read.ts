import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import { twinEntrySource } from './lightningcss-twin.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';
import type { TwinSubstitutionHook } from './twin-substitution.ts';

const safeReflectApply = Reflect.apply.bind(Reflect);
const stringEndsWithPrimordial = String.prototype.endsWith;
const utf8KeepingBom = new TextDecoder('utf-8', { ignoreBOM: true });

function safeEndsWith(value: string, suffix: string): boolean {
  return safeReflectApply(stringEndsWithPrimordial, value, [suffix]) as boolean;
}

export type ModuleKind = 'cjs' | 'esm' | 'json' | 'builtin' | 'text';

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
    return readResolvedModule(vfs, target, findScope, twinHook, true);
  }
  // CJS keeps a BOM (so `\uFEFF#!` is a SyntaxError). JSON and ESM strip it.
  const kept = utf8KeepingBom.decode(bytes);
  const raw = kept.charCodeAt(0) === 0xfeff ? kept.slice(1) : kept;
  const withoutShebang = (text: string) =>
    text.charCodeAt(0) === 0x23 && text.charCodeAt(1) === 0x21
      ? text.replace(/^#![^\n]*/, '')
      : text;
  const compiledSource = withoutShebang(raw);
  const kind = detectKind(filePath, scope?.pkg.type, compiledSource);
  const source = kind === 'cjs' ? withoutShebang(kept) : kind === 'esm' ? compiledSource : raw;
  return {
    id: filePath,
    twinCandidate,
    kind,
    source: scope ? twinEntrySource(scope, filePath, source, twinHook) : source,
    packageRoot: scope ? scope.dir : null,
  };
}

function detectKind(filePath: string, scopeType: string | undefined, source: string): ModuleKind {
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
  // Unknown extension — assume CJS, matches Node's default for `.js` in non-module packages.
  return 'cjs';
}
