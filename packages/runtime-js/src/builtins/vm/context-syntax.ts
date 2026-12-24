/** The engine's own verdict on a script's syntax, without running it. */

import { NotImplementedError } from '@riftydev/io';
import { HostFunction } from '../../internal/host-function.ts';
import { trivia } from './context-text.ts';
import type { CompiledScript } from './types.ts';

type Place = Pick<CompiledScript, 'filename' | 'lineOffset'>;

const parse = new HostFunction('$code', '$stop', 'eval(`throw $stop;${$code}`)') as (
  code: string,
  stop: symbol,
) => void;
const STOP = Symbol('stop');
/** A script that may start with directives: a string comes first. */
const DIRECTIVES = new RegExp(`^${trivia()}["']`);

export function checkSyntax(code: string): void {
  const text = code.replace(/^#!.*/, '');
  try {
    parse(text, STOP);
  } catch (error) {
    if (error !== STOP) throw error;
  }
  // What stops it above ends its directives; a function's body keeps them.
  if (DIRECTIVES.test(text)) new HostFunction(text);
}

/** Node's head of a `SyntaxError`'s stack: where acorn stopped, the line and a mark under it. */
function place(error: unknown, code: string, at: { line: number; column: number }, script: Place) {
  if (!(error instanceof SyntaxError)) return;
  const line = code.split(/\r\n|[\n\r\u2028\u2029]/)[at.line - 1] ?? '';
  // V8 marks one character of a name declared twice, and nothing at the end of the code.
  const token = /already been declared$/.test(error.message)
    ? /^./
    : /^(?:[\w$]+|"[^"]*"|'[^']*'|.)/;
  const mark =
    line.slice(0, at.column).replace(/[^\t]/g, ' ') +
    '^'.repeat(token.exec(line.slice(at.column))?.[0].length ?? 0);
  const head = `${script.filename ?? 'evalmachine.<anonymous>'}:${at.line + (script.lineOffset ?? 0)}`;
  Object.defineProperty(error, 'stack', {
    value: `${head}\n${line}\n${mark}\n\n${error.stack}`,
    writable: true,
    configurable: true,
  });
}

/** `code` acorn refused: the engine's `SyntaxError`, or syntax only the engine knows. */
export function unknownSyntax(code: string, error: unknown, script?: Place): unknown {
  const { loc, message } = error as { loc?: { line: number; column: number }; message: string };
  try {
    checkSyntax(code);
  } catch (refused) {
    // Node adds the head as an error leaves a script: one of `eval` may be caught in it.
    if (loc && script) place(refused, code, loc, script);
    return refused;
  }
  // Too deep for the parser.
  if (!(error instanceof SyntaxError)) return error;
  // The engine was asked inside a function, where it is allowed.
  if (message.startsWith("'new.target'"))
    return new SyntaxError('new.target expression is not allowed here');
  return new NotImplementedError('vm.rewrite.syntax', message);
}
