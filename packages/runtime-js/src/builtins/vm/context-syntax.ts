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

const TOKEN = /^(?:[\w$]+|"[^"]*"|'[^']*'|["'].*|\/\*.*|.)/;
const LAST_TOKEN = /(?:[\w$]+|"[^"]*"|'[^']*'|\S)(?=\s*$)/;
const REGEXP = /^\/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\])+\/\w*/;

/** What V8 marks of `code` for `message`, where acorn stopped at `pos`: start and length. */
function marked(message: string, code: string, pos: number): readonly [number, number] {
  if (message === 'Unexpected end of input') return [code.length, 0];
  // V8 is still at the token before.
  if (/^(?:missing \) after argument list|await is only valid)/.test(message)) {
    const last = LAST_TOKEN.exec(code.slice(0, pos));
    if (last) return [last.index, last[0].length];
  }
  let at = pos;
  let token = TOKEN;
  if (/^Cannot use 'import\.meta'/.test(message)) at = code.indexOf('meta', pos);
  // One character of a name declared twice.
  else if (/already been declared$/.test(message)) token = /^./;
  else if (/^Invalid regular expression/.test(message)) {
    at = pos - 1;
    token = REGEXP;
  }
  return [at, token.exec(code.slice(at))?.[0].length ?? 0];
}

/** Node's head of a `SyntaxError`'s stack: the line acorn stopped on, at `pos`, and a mark under it. */
export function place(error: unknown, code: string, pos: number, script: Place): void {
  if (!(error instanceof SyntaxError)) return;
  const [start, length] = marked(error.message, code, pos);
  const before = code.slice(0, start).split(/\r\n|[\n\r\u2028\u2029]/);
  const own = before[before.length - 1] ?? '';
  const line = own + (/^.*/.exec(code.slice(start))?.[0] ?? '');
  const mark = own.replace(/[^\t]/g, ' ') + '^'.repeat(length);
  const head = `${script.filename ?? 'evalmachine.<anonymous>'}:${before.length + (script.lineOffset ?? 0)}`;
  Object.defineProperty(error, 'stack', {
    value: `${head}\n${line}\n${mark}\n\n${error.stack}`,
    writable: true,
    configurable: true,
  });
}

/** `code` acorn refused: the engine's `SyntaxError`, or syntax only the engine knows. */
export function unknownSyntax(code: string, error: unknown, script?: Place): unknown {
  const { pos, message } = error as { pos?: number; message: string };
  try {
    checkSyntax(code);
  } catch (refused) {
    // Node adds the head as an error leaves a script: one of `eval` may be caught in it.
    if (pos !== undefined && script) place(refused, code, pos, script);
    return refused;
  }
  // Too deep for the parser.
  if (!(error instanceof SyntaxError)) return error;
  // The engine was asked inside a function, where it is allowed.
  if (message.startsWith("'new.target'"))
    return new SyntaxError('new.target expression is not allowed here');
  return new NotImplementedError('vm.host.syntax', message);
}
