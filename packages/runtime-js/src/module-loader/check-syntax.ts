/**
 * `node --check` (Node `internal/main/check_syntax`): the program compiled as Node would load it,
 * never run or linked. V8 judges and words a fault; acorn, reading the same source, places it.
 */
import type { FsSync } from '@riftydev/vfs';
import { parse } from 'acorn';
import { refuseImportFormat } from './import-format-gap.ts';
import { nodeExtname } from './resolved-module-read.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';
import { findPackageScope } from './resolver.ts';

type Format = 'module' | 'commonjs' | undefined;

/** V8's words for ES module syntax in a script: Node takes them as "an ES module", no fault. */
const MODULE_SYNTAX = [
  'Cannot use import statement outside a module',
  "Unexpected token 'export'",
  "Cannot use 'import.meta' outside a module",
];
const COMMONJS_PARAMS = ['exports', 'require', 'module', '__filename', '__dirname'];

/** Node's `defaultGetFormat`; every other known extension compiles as CommonJS. */
function formatOf(vfs: FsSync, path: string): Format {
  const extension = nodeExtname(path);
  if (extension === '.mjs') return 'module';
  if (extension === '.js' || extension === '') {
    const type = findPackageScope(vfs, new Map(), path)?.pkg.type;
    return type === 'module' || type === 'commonjs' ? type : undefined;
  }
  if (!['.cjs', '.json', '.node', '.wasm', '.ts', '.mts', '.cts'].includes(extension))
    refuseImportFormat({ id: path, kind: 'unknown', source: '', packageRoot: null });
  return 'commonjs';
}

interface Place {
  /** The `<name>:<line>`, source line and caret Node prints before the error. */
  readonly head: string;
  readonly message: string;
}

function placeOf(name: string, source: string, module: boolean): Place | null {
  try {
    parse(source, {
      ecmaVersion: 'latest',
      sourceType: module ? 'module' : 'script',
      allowReturnOutsideFunction: !module,
      allowHashBang: true,
    });
    return null;
  } catch (fault) {
    const { message, loc, pos, raisedAt } = fault as {
      readonly message: string;
      readonly loc?: { readonly line: number; readonly column: number };
      readonly pos: number;
      readonly raisedAt: number;
    };
    if (loc === undefined) throw fault;
    const line = source.split('\n')[loc.line - 1] ?? '';
    // V8 underlines the token it stopped at, but only the start of a repeated declaration.
    const width = message.includes('has already been declared') ? 1 : Math.max(1, raisedAt - pos);
    return {
      head: `${name}:${loc.line}\n${line}\n${' '.repeat(loc.column)}${'^'.repeat(width)}\n\n`,
      message: message.replace(/ \(\d+:\d+\)$/u, ''),
    };
  }
}

/** The engine's own `import()`, which no bundler of this file reads as a dependency. */
// biome-ignore lint/security/noGlobalEval: fixed text.
const nativeImport = globalThis.eval('(url) => import(url)') as (url: string) => Promise<unknown>;

/** V8's reading of module source: only a fault is asked for, so the leading import never resolves. */
async function moduleFault(source: string): Promise<unknown> {
  const url = `data:text/javascript,${encodeURIComponent(`import "-";${source}`)}`;
  try {
    await nativeImport(url);
  } catch (fault) {
    return fault;
  }
  return undefined;
}

async function faultOf(source: string, format: Format): Promise<unknown> {
  // A hashbang line is a comment to V8 at the start of input only.
  const body = source.startsWith('#!') ? `//${source}` : source;
  if (format === 'module') {
    const place = placeOf('', source, true);
    if (place === null) return undefined;
    const fault = await moduleFault(body);
    return fault instanceof SyntaxError ? fault : new SyntaxError(place.message);
  }
  try {
    new Function(...COMMONJS_PARAMS, body);
    return undefined;
  } catch (fault) {
    if (format === undefined && fault instanceof SyntaxError) {
      if (MODULE_SYNTAX.includes(fault.message)) return undefined;
      if (detectJavaScriptKind(undefined, source, true) === 'esm') return undefined;
    }
    return fault;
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
  const fault = await faultOf(source, format);
  if (fault === undefined) return;
  if (fault instanceof SyntaxError)
    fault.stack = `${placeOf(name, source, format === 'module')?.head ?? `${name}\n\n`}SyntaxError: ${fault.message}`;
  throw fault;
}
