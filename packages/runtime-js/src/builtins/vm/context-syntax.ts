/** The engine's own verdict on a script's syntax, without running it. */

import { NotImplementedError } from '@riftydev/io';
import { type Token, parse } from 'acorn';
import { HostFunction } from '../../internal/host-function.ts';
import { BODY, trivia } from './context-text.ts';
import type { CompiledScript } from './types.ts';

type Place = Pick<CompiledScript, 'filename' | 'lineOffset'>;

const run = new HostFunction('$code', '$stop', 'eval(`throw $stop;${$code}`)') as (
  code: string,
  stop: symbol,
) => void;
const STOP = Symbol('stop');
/** A script that may start with directives: a string comes first. */
const DIRECTIVES = new RegExp(`^${trivia()}["']`);

export function checkSyntax(code: string): void {
  const text = code.replace(/^#!.*/, '');
  try {
    run(text, STOP);
  } catch (error) {
    if (error !== STOP) throw error;
  }
  // What stops it above ends its directives; a function's body keeps them.
  if (DIRECTIVES.test(text)) new HostFunction(text);
}

/** Where acorn stops in `code`, and what it has read: the last may be behind `pos`. */
export interface Stop {
  readonly pos: number;
  readonly tokens: readonly Token[];
}

export function acornStop(
  code: string,
  sourceType: 'script' | 'commonjs' | 'module',
  [head, tail] = ['', ''],
): Stop | undefined {
  const tokens: Token[] = [];
  try {
    parse(head + code + tail, { ecmaVersion: 'latest', sourceType, onToken: tokens as never });
  } catch (error) {
    const { pos } = error as { pos?: number };
    if (pos === undefined) return undefined;
    for (const token of tokens) {
      token.start -= head.length;
      token.end -= head.length;
    }
    return { pos: pos - head.length, tokens };
  }
  return undefined;
}

/** The engine's error for a function's body, which it reads to the end of the text, as Node's does. */
export function openBodyError(head: string, code: string): SyntaxError {
  try {
    run(head + code, STOP);
  } catch (error) {
    return error as SyntaxError;
  }
  throw new Error('unreachable: the function is not closed');
}

const TOKEN =
  /^(?:\.?\d[\w.]*|[\w$]+|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\$]|\$(?!\{))*(?:`|\$\{)?|\/\*.*|.)/s;
/** V8 marks the last token it has read. */
const READ =
  /^(?:missing \) after|Missing (?:initializer in (?:const|(?:await )?using)|catch or|\} in)|await is only|Function statements|Private field)/;
/** What a token starts with that the message names by its kind. */
const KINDS: Readonly<Record<string, RegExp>> = {
  string: /^["']/,
  number: /^\.?\d/,
  template: /^`/,
};
/** An assignment's operator. */
const ASSIGNS = /(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=(?![=>])/;
const REGEXP = /^\/(?:\\.|\[(?:\\.|[^\\\]])*\]|[^\\/[])*\/\w*|^./;
const DECLARES = /\b(?:const|let|var)\s+/g;

/** V8's position of the expression that the last of `tokens` ends: of a call, the name before `(`. */
function expressionStart(tokens: readonly Token[]): number {
  let depth = 0;
  let i = tokens.length;
  do {
    const { label } = (tokens[--i] as Token).type;
    if (/^[)\]}]$/.test(label)) depth++;
    else if (/^(?:[([{]|\$\{)$/.test(label)) depth--;
  } while (depth > 0 && i > 0);
  const [callee, open] = [tokens[i - 1], tokens[i] as Token];
  return open.type.label === '(' && callee && /^(?:name|new|super)$/.test(callee.type.label)
    ? callee.start
    : open.start;
}

/** What V8 marks of `code` for `message`: start and end. */
function marked(message: string, code: string, { pos, tokens }: Stop): readonly [number, number] {
  if (message === 'Unexpected end of input') return [code.length, code.length];
  const skip = (from: number) => from + (/^\s*/.exec(code.slice(from))?.[0].length ?? 0);
  const at = (start: number, token = TOKEN) =>
    [start, start + (token.exec(code.slice(start))?.[0].length ?? 0)] as const;
  const next = skip(pos);
  const before = tokens.filter(({ end }) => end <= pos).at(-1);
  const near = [at(next), before && ([before.start, before.end] as const), at(skip(at(next)[1]))];
  const find = (wanted: (text: string) => boolean) =>
    near.find((place) => place && wanted(code.slice(place[0])));
  const [, kind = '', quoted] = /^Unexpected (\w+)[^']*(?:'(.+)')?/s.exec(message) ?? [];
  if (quoted) {
    const [start] = find((text) => text.startsWith(quoted)) ?? [code.indexOf(quoted, next)];
    if (start >= 0) return [start, start + quoted.length];
  }
  if (message === 'Unexpected reserved word')
    return find((text) => /^await\b/.test(text)) ?? at(next);
  const starts = KINDS[kind];
  if (starts) return find((text) => starts.test(text)) ?? at(next);
  const [, keyword] = /^(?:Cannot use |')(import|super)\b(?!\.)/.exec(message) ?? [];
  if (keyword) return find((text) => text.startsWith(keyword)) ?? at(next);
  // V8 marks the dot of its first use.
  const [, own] = /^Private field '(#.+)' must/s.exec(message) ?? [];
  if (own) {
    const use = tokens.find(
      ({ type, start, end }, i) =>
        type.label === 'privateId' &&
        code.slice(start, end) === own &&
        tokens[i - 1]?.type.label === '.',
    );
    if (use) return [use.start - 1, use.start];
  }
  if (READ.test(message)) {
    const read = message.startsWith('Missing catch') ? tokens.at(-1) : before;
    return read ? [read.start, read.end] : at(next);
  }
  if (/^Undefined label|does not denote/.test(message))
    return at(skip(next + (/^(?:break|continue)/.exec(code.slice(next))?.[0].length ?? 0)));
  if (message.startsWith('Malformed arrow') && before)
    return [expressionStart(tokens.slice(0, tokens.indexOf(before) + 1)), before.start];
  if (message.startsWith('Invalid left-hand side in assignment')) {
    const rest = code.slice(pos);
    const { index } = ASSIGNS.exec(rest) ?? { index: 0 };
    return [pos, pos + rest.slice(0, index).trimEnd().length];
  }
  if (message.startsWith('Missing initializer in destructuring')) {
    const before = code.slice(0, pos);
    let start = pos;
    for (const { 0: word, index } of before.matchAll(DECLARES)) start = index + word.length;
    return [start, before.trimEnd().length];
  }
  if (/^Cannot use 'import\.meta'/.test(message)) return at(code.indexOf('meta', pos));
  // One character of a name declared twice.
  const [, twice] = /^Identifier '(.+)' has already been declared$/s.exec(message) ?? [];
  if (twice) return at(code.lastIndexOf(twice, pos), /^./);
  if (message.startsWith('Invalid regular expression'))
    return at(code.lastIndexOf('/', pos - 1), message.includes(': /') ? REGEXP : /^./);
  // A number with a name behind it, a name up to its bad escape.
  const illegal = /(?<![\w$])(?:\d+(?=\\?$)|[\w$]*\\$)/.exec(code.slice(0, pos));
  return illegal ? [illegal.index, illegal.index + illegal[0].length] : at(next);
}

const lines = (text: string) => text.split(/\r\n|[\n\r\u2028\u2029]/);

/** The line V8 stopped on under its file's name, and a mark under it. */
export function placeAbove(message: string, code: string, stop: Stop, script: Place): string {
  const [start, end] = marked(message, code, stop);
  const before = lines(code.slice(0, start));
  const own = before[before.length - 1] ?? '';
  const [line = ''] = lines(code.slice(start));
  const endColumn = (lines(code.slice(0, end)).at(-1) as string).length;
  // Node's: nothing where the mark ends on another line, before the column it starts at.
  // And room for 1020 characters.
  const mark =
    endColumn < own.length
      ? ''
      : (own.replace(/[^\t]/g, ' ') + '^'.repeat(endColumn - own.length)).slice(0, 1020);
  const head = `${script.filename ?? 'evalmachine.<anonymous>'}:${before.length + (script.lineOffset ?? 0)}`;
  return `${head}\n${own}${line}\n${mark}\n`;
}

/** Node's head of a `SyntaxError`'s stack. */
export function place(error: unknown, code: string, stop: Stop, script: Place): void {
  if (!(error instanceof SyntaxError) || typeof error.stack !== 'string') return;
  Object.defineProperty(error, 'stack', {
    value: `${placeAbove(error.message, code, stop, script)}\n${error.stack}`,
    writable: true,
    configurable: true,
  });
}

/** `code` acorn refused: the engine's `SyntaxError`, or syntax only the engine knows. */
export function unknownSyntax(code: string, error: unknown, script?: Place): unknown {
  const { message } = error as { message: string };
  try {
    checkSyntax(code);
  } catch (refused) {
    // Node adds the head as an error leaves a script: one of `eval` may be caught in it.
    const stop = script && acornStop(code, 'script');
    if (stop) place(refused, code, stop, script);
    return refused;
  }
  // Too deep for the parser.
  if (!(error instanceof SyntaxError)) return error;
  // The engine was asked inside a function, where it is allowed.
  if (message.startsWith("'new.target'"))
    return new SyntaxError('new.target expression is not allowed here');
  return new NotImplementedError('vm.host.syntax', message);
}

/** The body starts on the first line: lines stay Node's, `originalText` puts the break back. */
export const functionHead = (params: readonly string[]): string =>
  `(function (${params.join(', ')}) {${BODY}`;

const { captureStackTrace } = Error as unknown as {
  captureStackTrace(error: object, below: (...args: never[]) => unknown): void;
};

/**
 * What `compileFunction` throws for `error`: the engine's `SyntaxError` for the body by itself, with
 * Node's place of it, from `caller`'s frame on; a named gap for syntax only the engine knows.
 */
export function unknownBody(
  code: string,
  params: readonly string[],
  error: unknown,
  script: CompiledScript,
  caller: (...args: never[]) => unknown,
): unknown {
  if (!(error instanceof SyntaxError)) return error;
  let refused: SyntaxError;
  try {
    new HostFunction(...params, code);
    return new NotImplementedError('vm.host.syntax', error.message);
  } catch (engines) {
    refused = engines as SyntaxError;
  }
  const head = functionHead(params);
  // By itself, else in the whole function: `let a` over a parameter `a`.
  const inBody = acornStop(code, 'commonjs');
  const stop = inBody ?? acornStop(code, 'commonjs', [head, '\n})']);
  const open = openBodyError(head, code);
  // At the end of the text the engine, asked with a brace behind the body, speaks of the brace.
  if (
    stop?.pos === code.length ||
    (open.message !== refused.message && refused.message === BRACE && code[stop?.pos ?? 0] !== '}')
  )
    refused = open;
  // A body that closes its function: the engine went on behind it.
  else if (inBody && code[inBody.pos] === '}' && isBody(code.slice(0, inBody.pos)))
    refused = new SyntaxError(BRACE);
  captureStackTrace(refused, caller);
  if (stop) place(refused, code, stop, script);
  return refused;
}

const BRACE = "Unexpected token '}'";

function isBody(code: string): boolean {
  try {
    new HostFunction(code);
    return true;
  } catch {
    return false;
  }
}
