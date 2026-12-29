/**
 * `node --check` (Node `internal/main/check_syntax`): the program compiled as Node would load it,
 * never run or linked. V8 judges and words a fault; acorn, reading the same source, places it.
 */
import type { FsSync } from '@riftydev/vfs';
import type { Node as AcornNode, Options, Parser, tokTypes, tokenizer } from 'acorn';
import type { markFatalDecorated } from '../../builtins/fatal-report.ts';
import type { refuseImportFormat } from '../../module-loader/import-format-gap.ts';
import type { createPkgCache, findPackageScope } from '../../module-loader/package-scope.ts';
import type {
  isTypeScriptFile,
  nodeExtname,
  packageTypeOf,
} from '../../module-loader/resolved-module-read.ts';
import type { detectJavaScriptKind } from '../../module-loader/resolver-profile.ts';
import type { Place, placeOf } from '../../module-loader/source-place.ts';

/** The bundle's own, of `module-loader/check-syntax.ts`. */
export interface SyntaxTools {
  readonly Parser: typeof Parser;
  readonly tokTypes: typeof tokTypes;
  readonly tokenizer: typeof tokenizer;
  readonly markFatalDecorated: typeof markFatalDecorated;
  readonly refuseImportFormat: typeof refuseImportFormat;
  readonly createPkgCache: typeof createPkgCache;
  readonly findPackageScope: typeof findPackageScope;
  readonly isTypeScriptFile: typeof isTypeScriptFile;
  readonly nodeExtname: typeof nodeExtname;
  readonly packageTypeOf: typeof packageTypeOf;
  readonly detectJavaScriptKind: typeof detectJavaScriptKind;
  readonly placeOf: typeof placeOf;
}

export type CheckedProgram =
  | { readonly vfs: FsSync; readonly path: string }
  | { readonly module: boolean };

type Format = 'module' | 'commonjs' | undefined;

/** V8's words for ES module syntax in a script: Node takes them as "an ES module", no fault. */
const MODULE_SYNTAX = [
  'Cannot use import statement outside a module',
  "Unexpected token 'export'",
  "Cannot use 'import.meta' outside a module",
];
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

const AsyncFunction = (async () => {}).constructor as new (body: string) => unknown;
/** acorn's words for what only a module, not a function body, refuses, and V8's. */
const MODULE_ONLY: readonly (readonly [RegExp, string])[] = [
  [/^'return' outside of function$/u, 'Illegal return statement'],
  [/^Duplicate export '(.*)'$/u, "Duplicate export of '$1'"],
  [/^(Export '.*' is not defined)$/u, '$1 in module'],
];

/** V8's words for a token it did not expect. */
function unexpected({ tokTypes, tokenizer }: SyntaxTools, source: string, pos: number): string {
  const { type, start, end } = tokenizer(source.slice(pos), { ecmaVersion: 'latest' }).getToken();
  if (type === tokTypes.eof) return 'Unexpected end of input';
  if (type === tokTypes.string) return 'Unexpected string';
  if (type === tokTypes.num) return 'Unexpected number';
  const kind = type === tokTypes.name ? 'identifier' : 'token';
  return `Unexpected ${kind} '${source.slice(pos + start, pos + end)}'`;
}

/** V8's words where the fault is a stray `}` or the source's end: neither closes the body V8 compiles. */
function closing(
  tools: SyntaxTools,
  source: string,
  { message, pos }: Place,
  words: string,
): string | null {
  const closes = source[pos] === '}' || !source.slice(pos).trim();
  return closes && message === 'Unexpected token' && words.startsWith('Unexpected')
    ? unexpected(tools, source, pos)
    : null;
}

interface ModuleParser {
  readonly input: string;
  parse(): unknown;
  parseImport(node: AcornNode): AcornNode;
  parseExport(node: AcornNode, exports: unknown): AcornNode & { declaration?: unknown };
}

/**
 * V8's words for the fault of a module acorn refuses. No host compiles module source without
 * running it, so V8 reads it as a strict async body, `import` and `export` blanked up to the fault.
 */
function moduleFault(tools: SyntaxTools, source: string, place: Place): string {
  const { message, pos } = place;
  for (const [acorn, v8] of MODULE_ONLY) if (acorn.test(message)) return message.replace(acorn, v8);
  if (message.startsWith("'import' and 'export' may only"))
    return unexpected(tools, source, source.startsWith('import', pos) ? pos + 6 : pos);
  const cuts: { readonly start: number; end: number; text: string }[] = [];
  const Base = tools.Parser as unknown as new (options: Options, input: string) => ModuleParser;
  class Recorder extends Base {
    override parseImport(node: AcornNode): AcornNode {
      const cut = { start: node.start, end: node.start, text: '' };
      cuts.push(cut);
      const done = super.parseImport(node);
      cut.end = done.end;
      cut.text = ';';
      return done;
    }
    override parseExport(node: AcornNode, exports: unknown) {
      const [word, value] = /^export(\s+default\b)?/u.exec(this.input.slice(node.start)) ?? [''];
      const cut = { start: node.start, end: node.start + word.length, text: value ? ';0,' : ';' };
      cuts.push(cut);
      const done = super.parseExport(node, exports);
      if (!done.declaration) cut.end = done.end;
      return done;
    }
  }
  try {
    new Recorder({ ecmaVersion: 'latest', sourceType: 'module' }, source).parse();
  } catch {
    // The caller's own parse has the fault; this one is read for `cuts`.
  }
  const last = cuts.at(-1);
  if (message === 'Unexpected token' && last !== undefined) {
    if (last.text === '') return unexpected(tools, source, pos);
    if (/^export\s*$/u.test(source.slice(last.start, pos))) return "Unexpected token 'export'";
  }
  let body = '';
  let from = 0;
  for (const { start, end, text } of cuts) {
    body += source.slice(from, start) + text;
    from = end;
  }
  try {
    new AsyncFunction(`"use strict";${body}${source.slice(from)}`);
  } catch (fault) {
    const words = (fault as Error).message;
    const closed = closing(tools, source, place, words);
    if (closed !== null) return closed;
    if (words.startsWith('await is only valid')) return 'Unexpected reserved word';
    if (!MODULE_SYNTAX.includes(words)) return words;
  }
  return message;
}

function faultOf(tools: SyntaxTools, source: string, format: Format): unknown {
  const { placeOf } = tools;
  // A hashbang line is a comment to V8 at the start of input only.
  const body = source.replace(/^#!/u, '//');
  if (format === 'module') {
    const place = placeOf('', source, 'module');
    return place === null ? undefined : new SyntaxError(moduleFault(tools, body, place));
  }
  try {
    new Function(...COMMONJS_PARAMS, body);
    return undefined;
  } catch (fault) {
    if (!(fault instanceof SyntaxError)) return fault;
    if (format === undefined) {
      if (MODULE_SYNTAX.includes(fault.message)) return undefined;
      if (tools.detectJavaScriptKind(undefined, source, true) === 'esm') return undefined;
    }
    const place = placeOf('', source, 'commonjs');
    const closed = place && closing(tools, source, place, fault.message);
    return closed ? new SyntaxError(closed) : fault;
  }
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
  const fault = faultOf(tools, source, format);
  if (fault === undefined) return;
  if (fault instanceof SyntaxError) {
    tools.markFatalDecorated(fault);
    fault.stack = `${tools.placeOf(name, source, format === 'module' ? 'module' : 'commonjs', fault.message)?.head ?? `${name}\n\n`}SyntaxError: ${fault.message}`;
  }
  throw fault;
}
