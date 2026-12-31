import { type Options, Parser, type Program } from 'acorn';

/** A scope of more names is searched through a `Set`; for fewer acorn's own arrays are faster. */
export const MANY_NAMES = 64;

/** acorn's names of a scope, which it reads by `indexOf`: a `Set` finds them, else N names cost N². */
class Names extends Array<string> {
  readonly #names = new Set<string>();

  override push(...names: string[]): number {
    for (const name of names) this.#names.add(name);
    return super.push(...names);
  }

  override indexOf(name: string, from?: number): number {
    return this.#names.has(name) ? super.indexOf(name, from) : -1;
  }
}

function searchable(names: string[]): string[] {
  if (!(names.length > MANY_NAMES) || names instanceof Names) return names;
  const many = new Names();
  for (const name of names) many.push(name);
  return many;
}

interface Scopes {
  scopeStack: { var: string[]; lexical: string[]; functions: string[] }[];
  declareName(name: string, binding: number, pos: number): void;
}

const LinearParser = Parser.extend(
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
    } as unknown as typeof Parser,
);

/** acorn's `parse`, in linear time in the declarations of a scope; a module's `export { … }` list still searches. */
export const parse = (input: string, options: Options): Program =>
  LinearParser.parse(input, options);
