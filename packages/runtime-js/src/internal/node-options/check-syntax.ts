/**
 * `node --check` (Node `internal/main/check_syntax`): the program compiled as Node would load it,
 * never run or linked. Its fault: `builtins/vm/source-syntax.ts`.
 */
import type { FsSync } from '@riftydev/vfs';
import type { markFatalDecorated } from '../../builtins/fatal-report.ts';
import type { sourceSyntax } from '../../builtins/vm/scope-engine-file.ts';
import type { refuseImportFormat } from '../../module-loader/import-format-gap.ts';
import type { createPkgCache, findPackageScope } from '../../module-loader/package-scope.ts';
import type {
  isTypeScriptFile,
  nodeExtname,
  packageTypeOf,
} from '../../module-loader/resolved-module-read.ts';
import type { detectJavaScriptKind } from '../../module-loader/resolver-profile.ts';

/** The bundle's own, of `module-loader/check-syntax.ts`. */
export interface SyntaxTools {
  readonly markFatalDecorated: typeof markFatalDecorated;
  readonly refuseImportFormat: typeof refuseImportFormat;
  readonly createPkgCache: typeof createPkgCache;
  readonly findPackageScope: typeof findPackageScope;
  readonly isTypeScriptFile: typeof isTypeScriptFile;
  readonly nodeExtname: typeof nodeExtname;
  readonly packageTypeOf: typeof packageTypeOf;
  readonly detectJavaScriptKind: typeof detectJavaScriptKind;
  readonly sourceSyntax: typeof sourceSyntax;
}

export type CheckedProgram =
  | { readonly vfs: FsSync; readonly path: string }
  | { readonly module: boolean };

type Format = 'module' | 'commonjs' | undefined;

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
  const { faultOf, placeOf } = tools.sourceSyntax();
  const fault = faultOf(
    source,
    format,
    (text) => tools.detectJavaScriptKind(undefined, text, true) === 'esm',
  );
  if (fault === undefined) return;
  if (fault instanceof SyntaxError) {
    tools.markFatalDecorated(fault);
    fault.stack = `${placeOf(name, source, format === 'module' ? 'module' : 'commonjs', fault.message)?.head ?? `${name}\n\n`}SyntaxError: ${fault.message}`;
  }
  throw fault;
}
