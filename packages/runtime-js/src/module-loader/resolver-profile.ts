import { primordials } from '@riftydev/io';
import { parse as acornParse } from 'acorn';
import { HostFunction } from '../internal/host-function.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';

const { ObjectPrototypeIsPrototypeOf, StringPrototypeSlice } = primordials;
const evalErrorPrototype = EvalError.prototype;
const CJS_WRAPPER_PARAMS = 'exports,require,module,__filename,__dirname';

export interface FileDirResolutionOrder {
  readonly extensions: readonly string[];
  readonly indexFiles: readonly string[];
  readonly useModuleField: boolean;
}

const IMPORT_EXTENSIONS = ['.js', '.mjs', '.cjs', '.json'] as const;
const IMPORT_INDEX_FILES = ['index.js', 'index.mjs', 'index.cjs', 'index.json'] as const;

// Node's own table. Its fallback never invents an ESM/TS-family suffix. Explicit ESM
// files and package targets remain eligible after the resolver names them.
export const REQUIRE_EXTENSIONS = ['.js', '.json', '.node'] as const;
const REQUIRE_INDEX_FILES = ['index.js', 'index.json', 'index.node'] as const;

const TSCONFIG_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json'] as const;
const TSCONFIG_INDEX_FILES = [
  'index.ts',
  'index.tsx',
  'index.js',
  'index.jsx',
  'index.mjs',
  'index.cjs',
  'index.json',
] as const;

export const IMPORT_RESOLUTION: FileDirResolutionOrder = {
  extensions: IMPORT_EXTENSIONS,
  indexFiles: IMPORT_INDEX_FILES,
  useModuleField: true,
};

const REQUIRE_RESOLUTION: FileDirResolutionOrder = {
  extensions: REQUIRE_EXTENSIONS,
  indexFiles: REQUIRE_INDEX_FILES,
  useModuleField: false,
};

export const TSCONFIG_RESOLUTION: FileDirResolutionOrder = {
  extensions: TSCONFIG_EXTENSIONS,
  indexFiles: TSCONFIG_INDEX_FILES,
  useModuleField: true,
};

/** `require`'s order for the loader's live `Module._extensions` keys, as Node's `_findPath` reads them. */
export function requireResolutionOrder(extensions: readonly string[]): FileDirResolutionOrder {
  const known = REQUIRE_EXTENSIONS;
  if (extensions.length === known.length && known.every((ext, i) => ext === extensions[i]))
    return REQUIRE_RESOLUTION;
  return {
    extensions,
    indexFiles: extensions.map((ext) => `index${ext}`),
    useModuleField: false,
  };
}

const ESM_CONDITIONS: readonly string[] = ['node', 'import', 'module-sync', 'default'];
const CJS_CONDITIONS: readonly string[] = ['node', 'require', 'module-sync', 'default'];
let userConditionsFor: readonly string[] = [];
let userEsmConditions = ESM_CONDITIONS;
let userCjsConditions = CJS_CONDITIONS;

/** The `context.conditions` a resolve hook passed on, during the resolution it asked for. */
let imposedConditions: readonly string[] | undefined;
export const conditionsImposed = (): boolean => imposedConditions !== undefined;
export function withConditions<T>(conditions: readonly string[], resolve: () => T): T {
  const outer = imposedConditions;
  imposedConditions = [...conditions, 'default'];
  try {
    return resolve();
  } finally {
    imposedConditions = outer;
  }
}

/** Node's defaults plus the realm's `--conditions` (ADR-0449), for every resolution. */
export function activeConditions(esm: boolean): readonly string[] {
  if (imposedConditions !== undefined) return imposedConditions;
  const user = nodeStartupOptions().conditions;
  if (user !== userConditionsFor) {
    userConditionsFor = user;
    userEsmConditions = [...ESM_CONDITIONS, ...user];
    userCjsConditions = [...CJS_CONDITIONS, ...user];
  }
  return esm ? userEsmConditions : userCjsConditions;
}

/**
 * Node's ambiguous `.js` syntax detection after package-scope classification; `known`: the
 * detection of `source` computed ahead ({@link detectSyntax}).
 */
export function detectJavaScriptKind(
  scopeType: string | undefined,
  source: string,
  syntaxDetection: boolean,
  known?: 'cjs' | 'esm',
): 'cjs' | 'esm' {
  if (scopeType === 'module') return 'esm';
  if (scopeType === 'commonjs' || !syntaxDetection) return 'cjs';
  return known ?? detectSyntax(source);
}

/** Node's syntax detection of a file no package type classifies: ES module only if it fails as CommonJS and parses as one, or breaks there on module syntax. */
export function detectSyntax(source: string): 'cjs' | 'esm' {
  if (parsesAsCommonJs(source)) return 'cjs';
  return parsesWithAcorn(source, 'module') || breaksOnModuleSyntax(source, CJS_WRAPPER_PARAMS)
    ? 'esm'
    : 'cjs';
}

/** No CommonJS, and a whole ES module: `-e` strips the types of a text that is neither. */
export const isWholeEsModule = (source: string): boolean =>
  !parsesAsCommonJs(source) && parsesWithAcorn(source, 'module');

/**
 * Whether source that is no script is an ES module broken elsewhere: V8's complaint, which Node
 * decides by (`containsModuleSyntax`), names the module syntax. The body never runs.
 */
export const isBrokenEsModule = (source: string): boolean => breaksOnModuleSyntax(source, '');

function breaksOnModuleSyntax(source: string, params: string): boolean {
  try {
    new HostFunction(params, stripLeadingHashbang(source));
    return false;
  } catch (error) {
    return /^(?:Cannot use (?:import statement|'import\.meta') outside a module|Unexpected token 'export')$/u.test(
      (error as Error).message,
    );
  }
}

export function stripLeadingHashbang(source: string): string {
  if (source.length < 2 || source[0] !== '#' || source[1] !== '!') return source;
  for (let i = 2; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029') {
      return StringPrototypeSlice(source, i);
    }
  }
  return '';
}

function parsesAsCommonJs(source: string): boolean {
  const body = stripLeadingHashbang(source);
  try {
    // Compile only. A tagged template keeps equal-length edits out of V8's eval cache.
    // A fresh line ends comments and a declaration cannot complete a dangling if or label.
    new HostFunction(CJS_WRAPPER_PARAMS, `${body}\nconst {} = String.raw\`\`;`);
    return true;
  } catch (error) {
    if (!ObjectPrototypeIsPrototypeOf(evalErrorPrototype, error)) return false;
    // String compilation disabled by the host. Preserve the wrapper's lexical bindings.
    return parsesWithAcorn(`(function (${CJS_WRAPPER_PARAMS}) {\n${body}\n});`, 'script');
  }
}

function parsesWithAcorn(source: string, sourceType: 'script' | 'module'): boolean {
  // Acorn reads allowHashBang directly, including inherited options.
  const options = { __proto__: null, ecmaVersion: 'latest', sourceType } as const;
  try {
    acornParse(source, options);
    return true;
  } catch {
    return false;
  }
}
