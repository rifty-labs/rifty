/**
 * Node's names a shipped builtin lacks (ADR-0623): each a function, as Node's are, so a named import
 * links, that throws `NotImplementedError('<module>.<name>')` called or constructed. `names`: the
 * module's `generated/node-builtin-exports.ts` row; own names stay. Node functions only: a Node
 * constant or object is a value to give, not a throw; a module's test holds each name to Node's kind
 * (`runtime-js/src/builtins/crypto-node-names.test.ts`).
 */
import { NotImplementedError } from './errors.ts';

export function withNodeNames<T extends object>(
  module: string,
  target: T,
  names: string,
  hint: string,
): T {
  for (const name of names.split(' ')) {
    if (Object.hasOwn(target, name)) continue;
    // A property's function takes its key as `name`; `function`, not an arrow: `new` and
    // `instanceof` reach the throw and `false`, not a `TypeError`.
    const member = {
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
