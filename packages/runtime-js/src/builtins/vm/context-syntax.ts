/** The engine's own verdict on a script's syntax, without running it. */

import { NotImplementedError } from '@riftydev/io';
import { HostFunction } from '../../internal/host-function.ts';

const parse = new HostFunction('$code', '$stop', 'eval(`throw $stop;${$code}`)') as (
  code: string,
  stop: symbol,
) => void;
const STOP = Symbol('stop');
/** A script that may start with directives: a string comes first. */
const DIRECTIVES = /^(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*["']/;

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

/** `code` acorn refused: the engine's `SyntaxError`, or syntax only the engine knows. */
export function unknownSyntax(code: string, error: unknown): Error {
  checkSyntax(code);
  return new NotImplementedError('vm.rewrite.syntax', (error as Error).message);
}
