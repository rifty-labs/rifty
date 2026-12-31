import { type Options, Parser, type Program } from 'acorn';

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

interface Scope {
  var: string[];
  lexical: string[];
  functions: string[];
}
interface Scopes {
  scopeStack: Scope[];
  enterScope(flags: number): void;
}

/** acorn's scope as 8.16 has it; another shape is a loud error, never acorn's N² again. */
function changed(): never {
  throw new Error('acorn scopes changed: builtins/vm/acorn-parse.ts no longer applies');
}

const LinearParser = Parser.extend((Base) => {
  const enterScope = (Base.prototype as unknown as Partial<Scopes>).enterScope ?? changed();
  return class extends Base {
    enterScope(this: Scopes, flags: number): void {
      enterScope.call(this, flags);
      const scope = this.scopeStack[this.scopeStack.length - 1] as Scope | undefined;
      if (
        !scope ||
        !(['var', 'lexical', 'functions'] as const).every(
          (key) => Array.isArray(scope[key]) && scope[key].length === 0,
        )
      )
        changed();
      scope.var = new Names();
      scope.lexical = new Names();
      scope.functions = new Names();
    }
  };
});

/** acorn's `parse`, in linear time in the names of a scope. */
export const parse = (input: string, options: Options): Program =>
  LinearParser.parse(input, options);
