/** What a program added to Node's CommonJS wrapper (`Module.wrapper`, `Module.wrap`), as rifty compiles it. */
import { NotImplementedError } from '@riftydev/io';
import { WRAPPER } from '../builtins/module.ts';
import { HostFunction } from '../internal/host-function.ts';

const PARAMS = ['exports', 'require', 'module', '__filename', '__dirname'];

/** V8 takes `text` as it is; its own `SyntaxError` is for whoever compiles it. */
function compiles(...text: string[]): boolean {
  try {
    new HostFunction(...text);
    return true;
  } catch {
    return false;
  }
}

/** The text between Node's own halves of `Module.wrap(source)`: rifty compiles a function's body, Node any script. */
export function wrappedBody(Module: object, source: string, filename: string): string {
  const text: unknown = (Module as { wrap(script: string): unknown }).wrap(source);
  const [head, tail] = WRAPPER;
  if (typeof text === 'string' && text.startsWith(head) && text.endsWith(tail)) {
    const body = text.slice(head.length, -tail.length);
    // `});(function(){` in the addition: a script to Node, more than one function here.
    if (body === source || compiles(...PARAMS, body) || !compiles(text)) return body;
  }
  throw new NotImplementedError(
    'module.wrapper',
    `${filename}: only text added after Module.wrapper[0] and before Module.wrapper[1]`,
  );
}
