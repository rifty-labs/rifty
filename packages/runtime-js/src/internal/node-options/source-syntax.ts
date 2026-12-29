/**
 * What V8 says of a file that does not compile and where: only a broken file needs it, so it is
 * in `node-options.js`, which `-e` and `--check` read anyway. V8 judges and words a fault, nothing of the file runs; acorn,
 * reading the same source, places it.
 */
import {
  type Node as AcornNode,
  type Options,
  Parser,
  getLineInfo,
  tokTypes,
  tokenizer,
} from 'acorn';
import { acornStop, placeAbove, unknownBody } from '../../builtins/vm/context-syntax.ts';
import { HASHBANG } from '../../builtins/vm/context-text.ts';

/** V8's words for ES module syntax in a script: Node takes them as "an ES module", no fault. */
const MODULE_SYNTAX = [
  'Cannot use import statement outside a module',
  "Unexpected token 'export'",
  "Cannot use 'import.meta' outside a module",
];
const COMMONJS_PARAMS = ['exports', 'require', 'module', '__filename', '__dirname'];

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
function placeOf(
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
  // In a function that is not async; V8's own body takes the word for a name.
  [/^Cannot use keyword 'await'.*$/u, 'Unexpected reserved word'],
  [/^'new\.target' can only.*$/u, 'new.target expression is not allowed here'],
];

/** V8's words for a token it did not expect. */
function unexpected(source: string, pos: number): string {
  let token: ReturnType<ReturnType<typeof tokenizer>['getToken']>;
  try {
    token = tokenizer(source.slice(pos), { ecmaVersion: 'latest' }).getToken();
  } catch {
    // A division read as a regular expression that never ends; else no token to V8 either.
    return source[pos] === '/' ? "Unexpected token '/'" : 'Invalid or unexpected token';
  }
  const { type, start, end } = token;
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

function isExpression(text: string): boolean {
  try {
    new AsyncFunction(`"use strict";[${text}\n]`);
    return text.trim() !== '';
  } catch {
    return false;
  }
}

/**
 * V8's words for the fault of a module acorn refuses. No host compiles module source without
 * running it, so V8 reads it as a strict async body, `import` and `export` blanked up to the fault.
 */
function moduleFault(source: string, place: Place): string | undefined {
  const { message, pos } = place;
  for (const [acorn, v8] of MODULE_ONLY) if (acorn.test(message)) return message.replace(acorn, v8);
  if (/^(?:<!--|-->)/u.test(source.slice(pos, pos + 4)))
    return 'HTML comments are not allowed in modules';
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
      // A whole one takes nothing of what follows it.
      if (value) cuts.push({ start: done.end, end: done.end, text: ';' });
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
    // `import source x from`: V8's and Node's, not the parser's.
    if (/^import\s+source\s+(?!from\b)[\p{ID_Start}$_]/u.test(source.slice(last.start, pos + 1)))
      return undefined;
    if (last.text === '') return unexpected(source, pos);
    if (/^export\s*$/u.test(source.slice(last.start, pos))) return "Unexpected token 'export'";
  }
  let body = '';
  let from = 0;
  for (const { start, end, text } of cuts) {
    body += source.slice(from, start) + text;
    from = end;
  }
  let accepted: boolean;
  body += source.slice(from);
  try {
    // A name to V8's body, whatever is done with it.
    new AsyncFunction(`"use strict";${body.replace(/\bimport\s*\.\s*meta\b/gu, '(0)')}`);
    accepted = true;
  } catch (fault) {
    // The realm's constructor may have routed the text by rifty's parser once V8 has taken it.
    accepted = !(fault instanceof SyntaxError);
    const words = (fault as Error).message;
    const closed = closing(source, place, words);
    if (closed !== null) return closed;
    if (words.startsWith('await is only valid')) return 'Unexpected reserved word';
    if (!accepted && !MODULE_SYNTAX.includes(words)) return words;
  }
  if (accepted) {
    // The blanked imports hide what they declare.
    if (message.endsWith('has already been declared')) return message;
    // `export default a, b`: one expression, whole up to there; blanked, it takes more.
    if (
      message === 'Unexpected token' &&
      last?.text === ';0,' &&
      isExpression(source.slice(last.end, pos))
    )
      return unexpected(source, pos);
    // Syntax only V8 knows.
    return undefined;
  }
  if (message === 'Unexpected token') return unexpected(source, pos);
  if (/^(?:Unterminated string|Unexpected character)/.test(message))
    return 'Invalid or unexpected token';
  return /^(?:Unexpected|Cannot use) keyword/.test(message) ? 'Unexpected reserved word' : message;
}

/** V8's words for a module it refuses; `undefined` where rifty's parser alone does not know the syntax. */
function moduleWords(source: string): string | undefined {
  const body = source.replace(/^#!/u, '//');
  const place = placeOf('', body, 'module');
  return place === null ? undefined : moduleFault(body, place);
}

/** V8's error for a CommonJS file, Node's place in its `stack`; none for a text V8 takes. */
function commonJsError(code: string, filename: string): SyntaxError | undefined {
  const text = code.replace(/^#!/, HASHBANG);
  const script = { code, filename, lineOffset: 0, columnOffset: 0, importModule: undefined };
  const refused = unknownBody(text, COMMONJS_PARAMS, new SyntaxError(), script, commonJsError);
  if (!(refused instanceof SyntaxError)) return undefined;
  // A program's own `prepareStackTrace` may have made it no text.
  if (typeof refused.stack === 'string' && !refused.stack.startsWith(filename))
    refused.stack = `${filename}\n\n${refused.stack}`;
  return refused;
}

/** V8's words for a module rifty's parser refuses, and Node's place, which its `stack` has not. */
function moduleError(
  code: string,
  url: string,
): readonly [words: string, place: string] | undefined {
  const words = moduleWords(code);
  const stop = acornStop(code, 'module');
  if (words === undefined || !stop) return undefined;
  return [words, placeAbove(words, code, stop, { filename: url, lineOffset: 0 })];
}

export const sourceSyntax = { placeOf, commonJsError, moduleError };
export type SourceSyntax = typeof sourceSyntax;
