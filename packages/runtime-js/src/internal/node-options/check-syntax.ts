/**
 * `node --check` (Node `internal/main/check_syntax`): the program compiled as Node would load it,
 * never run or linked. Its fault: `module-loader/source-error.ts`.
 */
import type { FsSync } from '@riftydev/vfs';
import type { refuseImportFormat } from '../../module-loader/import-format-gap.ts';
import type { createPkgCache, findPackageScope } from '../../module-loader/package-scope.ts';
import type {
  isTypeScriptFile,
  nodeExtname,
  packageTypeOf,
} from '../../module-loader/resolved-module-read.ts';
import type { detectJavaScriptKind } from '../../module-loader/resolver-profile.ts';
import type { cjsSyntaxError, esmSyntaxError } from '../../module-loader/source-error.ts';
import type { HostFunction } from '../host-function.ts';

/** The bundle's own, of `module-loader/check-syntax.ts`. */
export interface SyntaxTools {
  readonly HostFunction: typeof HostFunction;
  readonly refuseImportFormat: typeof refuseImportFormat;
  readonly createPkgCache: typeof createPkgCache;
  readonly findPackageScope: typeof findPackageScope;
  readonly isTypeScriptFile: typeof isTypeScriptFile;
  readonly nodeExtname: typeof nodeExtname;
  readonly packageTypeOf: typeof packageTypeOf;
  readonly detectJavaScriptKind: typeof detectJavaScriptKind;
  readonly cjsSyntaxError: typeof cjsSyntaxError;
  readonly esmSyntaxError: typeof esmSyntaxError;
  /** What rifty's parser says of a module it does not take. */
  readonly moduleRefusal: (source: string, name: string) => unknown;
}

export type CheckedProgram =
  | { readonly vfs: FsSync; readonly path: string }
  | { readonly module: boolean };

type Format = 'module' | 'commonjs' | undefined;

const COMMONJS_PARAMS = ['exports', 'require', 'module', '__filename', '__dirname'];

/**
 * Node's `defaultGetFormat`; every other known extension compiles as CommonJS. TypeScript is not
 * stripped here, and Node reads its ES module syntax as it does an untyped `.js` file's.
 */
function formatOf(tools: SyntaxTools, vfs: FsSync, path: string): Format {
  const { nodeExtname, packageTypeOf, findPackageScope, createPkgCache } = tools;
  const extension = nodeExtname(path);
  const scopeType = () =>
    packageTypeOf(findPackageScope(vfs, createPkgCache(), path), path, 'import');
  if (extension === '.mjs') return 'module';
  if (extension === '.js' || extension === '') {
    const type = scopeType();
    return type === 'module' || type === 'commonjs' ? type : undefined;
  }
  if (tools.isTypeScriptFile(path)) {
    if (extension === '.ts') scopeType(); // Reads the package.json: a broken one is refused.
    return undefined;
  }
  if (!['.cjs', '.json', '.node', '.wasm'].includes(extension))
    tools.refuseImportFormat({ id: path, kind: 'unknown', source: '', packageRoot: null });
  return 'commonjs';
}

/** Settles for a program that compiles; rejects with the error as Node prints it. */
export async function checkNodeSyntax(
  tools: SyntaxTools,
  program: CheckedProgram,
  source: string,
): Promise<void> {
  const file = 'path' in program;
  const name = file ? program.path : '[stdin]';
  const format = file
    ? formatOf(tools, program.vfs, program.path)
    : program.module
      ? 'module'
      : 'commonjs';
  if (format === 'module') {
    const refused = tools.moduleRefusal(source, name);
    if (refused === undefined) return;
    throw tools.esmSyntaxError(refused, source, name);
  }
  try {
    // A hashbang line is a comment to V8 at the start of input only.
    new tools.HostFunction(...COMMONJS_PARAMS, source.replace(/^#!/u, '//'));
  } catch (refused) {
    // ES module syntax in a file of no type is no fault.
    if (format === undefined && tools.detectJavaScriptKind(undefined, source, true) === 'esm')
      return;
    throw tools.cjsSyntaxError(refused, source, name);
  }
}
