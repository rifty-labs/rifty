/**
 * `node --check` (Node `internal/main/check_syntax`): the program compiled as Node would load it,
 * never run or linked. V8 judges and words a fault; acorn, reading the same source, places it.
 */
import type { FsSync } from '@riftydev/vfs';
import { markFatalDecorated } from '../builtins/fatal-report.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { createPkgCache, findPackageScope } from './package-scope.ts';
import { isTypeScriptFile, nodeExtname, packageTypeOf } from './resolved-module-read.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';
import { MODULE_SYNTAX, closing, moduleSyntaxError, placeOf } from './syntax-fault.ts';

type Format = 'module' | 'commonjs' | undefined;

const COMMONJS_PARAMS = ['exports', 'require', 'module', '__filename', '__dirname'];

/**
 * Node's `defaultGetFormat`; every other known extension compiles as CommonJS. TypeScript is not
 * stripped here, and Node reads its ES module syntax as it does an untyped `.js` file's.
 */
function formatOf(vfs: FsSync, path: string): Format {
  const extension = nodeExtname(path);
  const scopeType = () =>
    packageTypeOf(findPackageScope(vfs, createPkgCache(), path), path, 'import');
  if (extension === '.mjs') return 'module';
  if (extension === '.js' || extension === '') {
    const type = scopeType();
    return type === 'module' || type === 'commonjs' ? type : undefined;
  }
  if (isTypeScriptFile(path)) {
    if (extension === '.ts') scopeType(); // Reads the package.json: a broken one is refused.
    return undefined;
  }
  if (!['.cjs', '.json', '.node', '.wasm'].includes(extension))
    refuseImportFormat({ id: path, kind: 'unknown', source: '', packageRoot: null });
  return 'commonjs';
}

/** The engine's error for `source`; none: it compiles. */
function faultOf(source: string, format: Format): unknown {
  if (format === 'module') return moduleSyntaxError(source);
  try {
    // A hashbang line is a comment to V8 at the start of input only.
    new Function(...COMMONJS_PARAMS, source.replace(/^#!/u, '//'));
    return undefined;
  } catch (fault) {
    if (!(fault instanceof SyntaxError)) return fault;
    if (format === undefined) {
      if (MODULE_SYNTAX.includes(fault.message)) return undefined;
      if (detectJavaScriptKind(undefined, source, true) === 'esm') return undefined;
    }
    const place = placeOf('', source, 'commonjs');
    const closed = place && closing(source, place, fault.message);
    return closed ? new SyntaxError(closed) : fault;
  }
}

/** Settles for a program that compiles; rejects with the error as Node prints it. */
export async function checkNodeSyntax(
  program: { readonly vfs: FsSync; readonly path: string } | { readonly module: boolean },
  source: string,
): Promise<void> {
  const file = 'path' in program;
  const name = file ? program.path : '[stdin]';
  const format = file
    ? formatOf(program.vfs, program.path)
    : program.module
      ? 'module'
      : 'commonjs';
  const fault = faultOf(source, format);
  if (fault === undefined) return;
  if (fault instanceof SyntaxError) {
    markFatalDecorated(fault);
    fault.stack = `${placeOf(name, source, format === 'module' ? 'module' : 'commonjs', fault.message)?.head ?? `${name}\n\n`}SyntaxError: ${fault.message}`;
  }
  throw fault;
}
