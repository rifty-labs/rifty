import { primordials } from '@riftydev/io';
import { type Identifier, type Options, Parser, type Program } from 'acorn';

/** A scope of more names is searched through a `Map`; for fewer acorn's own arrays are faster. */
export const MANY_NAMES = 64;

const { ObjectGetPrototypeOf, SafeMap } = primordials;
const arrayPush = primordials.ArrayPrototypePush as (self: string[], name: string) => number;
const arrayIndexOf = primordials.ArrayPrototypeIndexOf as (
  self: string[],
  name: string,
  from?: number,
) => number;

/**
 * acorn's names of a scope, which it reads by `indexOf`: a `SafeMap` finds the first index in O(1),
 * else N declarations or `export { … }` specifiers cost N².
 */
class Names extends Array<string> {
  readonly #first = new SafeMap<string, number>();

  override push(...names: string[]): number {
    let index = this.length;
    for (let i = 0; i < names.length; i++) {
      const name = names[i] as string;
      if (!this.#first.has(name)) this.#first.set(name, index);
      arrayPush(this, name);
      index++;
    }
    return this.length;
  }

  override indexOf(name: string, from?: number): number {
    const first = this.#first.get(name);
    if (first === undefined) return -1;
    return from === undefined || from === 0 ? first : arrayIndexOf(this, name, from);
  }
}

const namesPrototype = Names.prototype;

function searchable(names: string[]): string[] {
  if (!(names.length > MANY_NAMES) || ObjectGetPrototypeOf(names) === namesPrototype) return names;
  const many = new Names();
  for (let i = 0; i < names.length; i++) many.push(names[i] as string);
  return many;
}

interface Scopes {
  scopeStack: { var: string[]; lexical: string[]; functions: string[] }[];
  declareName(name: string, binding: number, pos: number): void;
  checkLocalExport(id: Identifier): void;
}

/** acorn's `Parser` with O(1) scope-name lookups once a scope exceeds {@link MANY_NAMES}. */
export const LinearParser: typeof Parser = Parser.extend(
  (Base) =>
    class extends (Base as unknown as new (...args: unknown[]) => Scopes) {
      /** The current scope is enough: only there do the names acorn searches in an outer one get declared. */
      override declareName(name: string, binding: number, pos: number): void {
        const scope = this.scopeStack[this.scopeStack.length - 1]!;
        scope.var = searchable(scope.var);
        scope.lexical = searchable(scope.lexical);
        scope.functions = searchable(scope.functions);
        super.declareName(name, binding, pos);
      }

      /** Local `export { … }` checks the module scope's `lexical` and `var` lists. */
      override checkLocalExport(id: Identifier): void {
        const top = this.scopeStack[0]!;
        top.lexical = searchable(top.lexical);
        top.var = searchable(top.var);
        super.checkLocalExport(id);
      }
    } as unknown as typeof Parser,
);

/** acorn's `parse`, in linear time in the declarations and local exports of a scope. */
export const parseLinear = (input: string, options: Options): Program =>
  LinearParser.parse(input, options);
