/**
 * Node's names a shipped builtin lacks (ADR-0623): each a function, as Node's are, so a named import
 * links, that throws `NotImplementedError('<module>.<name>')` called or constructed. `names`: the
 * module's `generated/node-builtin-exports.ts` row; own names stay. `detected`: names left absent, as
 * a package detects each by presence and its fallback works in rifty, so a throw would replace
 * working behavior; they stay in the module's `GAPS` row. Node functions only: a Node
 * constant or object is a value to give, not a throw; a module's test holds each name to Node's kind
 * (`runtime-js/src/builtins/crypto-node-names.test.ts`).
 */
import { NotImplementedError } from './errors.ts';

export function withNodeNames<T extends object>(
  module: string,
  target: T,
  names: string,
  hint: string,
  detected: readonly string[] = [],
): T {
  for (const name of names.split(' ')) {
    if (Object.hasOwn(target, name) || detected.includes(name)) continue;
    // A property's function takes its key as `name`.
    const member = {
      // biome-ignore lint/complexity/useArrowFunction: an arrow cannot construct: `new` and `instanceof` would be TypeErrors, not the throw and `false`.
      [name]: function (): never {
        throw new NotImplementedError(`${module}.${name}`, hint);
      },
    }[name];
    Object.defineProperty(target, name, {
      __proto__: null,
      value: member,
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }
  return target;
}
