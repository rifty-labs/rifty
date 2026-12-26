/**
 * `node --check` (Node `internal/main/check_syntax`): the program compiled as Node would load it,
 * never run or linked. V8 judges and words a fault; acorn, reading the same source, places it.
 */
import type { FsSync } from '@riftydev/vfs';
import {
  type Node as AcornNode,
  type Options,
  Parser,
  getLineInfo,
  tokTypes,
  tokenizer,
} from 'acorn';
import { markFatalDecorated } from '../builtins/fatal-report.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { isTypeScriptFile, nodeExtname } from './resolved-module-read.ts';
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

/** A package.json's `type` as Node reads it: what its members nest is skipped, not parsed. */
function packageType(manifest: string): string {
  let depth = 0;
  const outer = manifest.replace(/"(?:[^"\\\n]|\\.)*"|[{}[\]]|[^"{}[\]]+/g, (token) => {
    if (token === '{' || token === '[') return ++depth === 1 ? token : depth === 2 ? 'null' : '';
    if (token === '}' || token === ']') return --depth === 0 ? token : '';
    return depth > 1 ? '' : token;
  });
  const members: unknown = JSON.parse(outer);
  const { name = '', type = '' } = members as { name?: unknown; type?: unknown };
  if (typeof members !== 'object' || Array.isArray(members)) throw new TypeError('not an object');
  if (typeof name !== 'string' || typeof type !== 'string') throw new TypeError('not a string');
  return type;
}

/** The nearest package.json's `type`; Node reads no format past one it cannot read. */
function scopeType(vfs: FsSync, path: string): string {
  const scope = findPackageScope(vfs, new Map(), path);
  if (scope === null) return '';
  const file = `${scope.dir === '/' ? '' : scope.dir}/package.json`;
  const manifest = new TextDecoder().decode(vfs.readFileBytesSync(file));
  try {
    return packageType(manifest);
  } catch {
    // TODO(backlog: runtime-js/invalid-package-config): the module loader reads on.
    throw Object.assign(new Error(`Invalid package config ${file}.`), {
      code: 'ERR_INVALID_PACKAGE_CONFIG',
    });
  }
}

/**
 * Node's `defaultGetFormat`; every other known extension compiles as CommonJS. TypeScript is not
 * stripped here, and Node reads its ES module syntax as it does an untyped `.js` file's.
 */
function formatOf(vfs: FsSync, path: string): Format {
  const extension = nodeExtname(path);
  if (extension === '.mjs') return 'module';
  if (extension === '.js' || extension === '') {
    const type = scopeType(vfs, path);
    return type === 'module' || type === 'commonjs' ? type : undefined;
  }
  if (isTypeScriptFile(path)) {
    if (extension === '.ts') scopeType(vfs, path); // Reads the package.json: a broken one is refused.
    return undefined;
  }
  if (!['.cjs', '.json', '.node', '.wasm'].includes(extension))
    refuseImportFormat({ id: path, kind: 'unknown', source: '', packageRoot: null });
  return 'commonjs';
}

export interface Place {
  /** The `<name>:<line>`, source line and caret Node prints before the error, an empty line last. */
  readonly head: string;
  readonly message: string;
  readonly pos: number;
}

/** The token at `pos`: '' at the end, null for what acorn cannot read as one. */
function tokenAt(source: string, pos: number): string | null {
  try {
    const { start, end } = tokenizer(source.slice(pos), { ecmaVersion: 'latest' }).getToken();
    return source.slice(pos + start, pos + end);
  } catch {
    return null;
  }
}

interface PlacingParser {
  readonly lastTokStart: number;
  readonly lastTokEnd: number;
  parse(): unknown;
  parseVarId(declaration: AcornNode, kind: string): void;
}

/** acorn's place of the fault V8 words as `words`; where V8 looks back from it, V8's underline. */
export function placeOf(
  name: string,
  source: string,
  sourceType: 'module' | 'commonjs' | 'script',
  words = '',
): Place | null {
  const Base = Parser as unknown as new (options: Options, input: string) => PlacingParser;
  let declared = { start: 0, end: 0 };
  class Placing extends Base {
    override parseVarId(declaration: AcornNode, kind: string): void {
      super.parseVarId(declaration, kind);
      declared = { start: declaration.start, end: this.lastTokEnd };
    }
  }
  const parser = new Placing(
    {
      ecmaVersion: 'latest',
      sourceType,
      allowHashBang: true,
    },
    source,
  );
  try {
    parser.parse();
    return null;
  } catch (fault) {
    const { message, loc, pos, raisedAt } = fault as {
      readonly message: string;
      readonly loc?: { readonly line: number; readonly column: number };
      readonly pos: number;
      readonly raisedAt: number;
    };
    if (loc === undefined) throw fault;
    const before = { start: parser.lastTokStart, end: parser.lastTokEnd };
    let marked = {
      start: pos,
      end: pos + (tokenAt(source, pos)?.length ?? Math.max(1, raisedAt - pos)),
    };
    if (message.includes('has already been declared')) marked.end = pos + 1;
    else if (words.startsWith('Missing initializer') && declared.end === before.end)
      marked = declared;
    else if (
      message.startsWith("'new.target' can") ||
      words.startsWith('missing ) after') ||
      (words.startsWith('await is only') && source.slice(before.start, before.end) === 'await')
    )
      marked = before;
    const { line: number, column } = getLineInfo(source, marked.start);
    const line = source.split(/\r?\n/u)[number - 1] ?? '';
    const indent = line.slice(0, column).replace(/[^\t]/g, ' ');
    // Node draws none under what ends on a later line.
    const underline = source.slice(marked.start, marked.end).includes('\n')
      ? ''
      : `${indent}${'^'.repeat(marked.end - marked.start)}\n`;
    return {
      head: `${name}:${number}\n${line}\n${underline}\n`,
      message: message.replace(/ \(\d+:\d+\)$/u, ''),
      pos,
    };
  }
}

const AsyncFunction = (async () => {}).constructor as new (body: string) => unknown;
/** acorn's words for what only a module, not a function body, refuses, and V8's. */
const MODULE_ONLY: readonly (readonly [RegExp, string])[] = [
  [/^'return' outside of function$/u, 'Illegal return statement'],
  [/^Duplicate export '(.*)'$/u, "Duplicate export of '$1'"],
  [/^(Export '.*' is not defined)$/u, '$1 in module'],
];

/** V8's words for a token it did not expect. */
function unexpected(source: string, pos: number): string {
  const { type, start, end } = tokenizer(source.slice(pos), { ecmaVersion: 'latest' }).getToken();
  if (type === tokTypes.eof) return 'Unexpected end of input';
  if (type === tokTypes.string) return 'Unexpected string';
  if (type === tokTypes.num) return 'Unexpected number';
  const kind = type === tokTypes.name ? 'identifier' : 'token';
  return `Unexpected ${kind} '${source.slice(pos + start, pos + end)}'`;
}

/** V8's words where the fault is a stray `}` or the source's end: neither closes the body V8 compiles. */
function closing(source: string, { message, pos }: Place, words: string): string | null {
  const closes = source[pos] === '}' || !source.slice(pos).trim();
  return closes && message === 'Unexpected token' && words.startsWith('Unexpected')
    ? unexpected(source, pos)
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
function moduleFault(source: string, place: Place): string {
  const { message, pos } = place;
  for (const [acorn, v8] of MODULE_ONLY) if (acorn.test(message)) return message.replace(acorn, v8);
  if (message.startsWith("'import' and 'export' may only"))
    return unexpected(source, source.startsWith('import', pos) ? pos + 6 : pos);
  const cuts: { readonly start: number; end: number; text: string }[] = [];
  const Base = Parser as unknown as new (options: Options, input: string) => ModuleParser;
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
    if (last.text === '') return unexpected(source, pos);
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
    const closed = closing(source, place, words);
    if (closed !== null) return closed;
    if (words.startsWith('await is only valid')) return 'Unexpected reserved word';
    if (!MODULE_SYNTAX.includes(words)) return words;
  }
  return message;
}

function faultOf(source: string, format: Format): unknown {
  // A hashbang line is a comment to V8 at the start of input only.
  const body = source.replace(/^#!/u, '//');
  if (format === 'module') {
    const place = placeOf('', source, 'module');
    return place === null ? undefined : new SyntaxError(moduleFault(body, place));
  }
  try {
    new Function(...COMMONJS_PARAMS, body);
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
