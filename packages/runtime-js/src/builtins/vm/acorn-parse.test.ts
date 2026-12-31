import * as acorn from 'acorn';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from './acorn-parse.ts';

type Parse = (input: string, options: acorn.Options) => acorn.Program;

function outcome(read: Parse, input: string, sourceType: 'script' | 'module'): unknown {
  try {
    const options = { ecmaVersion: 'latest', sourceType, locations: true } as const;
    return JSON.parse(JSON.stringify(read(input, options)));
  } catch (error) {
    const { name, message, pos, loc, raisedAt } = error as SyntaxError & {
      pos?: number;
      loc?: unknown;
      raisedAt?: number;
    };
    return { name, message, pos, loc: JSON.parse(JSON.stringify(loc ?? null)), raisedAt };
  }
}

const NAMES = ['x', '__proto__', 'constructor', 'hasOwnProperty', 'toString', 'valueOf'];
const DECLARATIONS = [
  (n: string) => `let ${n};`,
  (n: string) => `const ${n} = 1;`,
  (n: string) => `var ${n};`,
  (n: string) => `function ${n}(){}`,
  (n: string) => `async function ${n}(){}`,
  (n: string) => `function* ${n}(){}`,
  (n: string) => `class ${n} {}`,
  (n: string) => `var [${n}] = [];`,
  (n: string) => `let { a: ${n} } = {};`,
];
/** Two declarations of one name: the same scope, blocks, bodies, heads, `catch`, `switch`. */
const PLACES = [
  (a: string, b: string) => `${a} ${b}`,
  (a: string, b: string) => `{ ${a} ${b} }`,
  (a: string, b: string) => `${a} { ${b} }`,
  (a: string, b: string) => `{ ${a} } ${b}`,
  (a: string, b: string) => `${a} { { ${b} } }`,
  (a: string, b: string) => `function f() { ${a} ${b} }`,
  (a: string, b: string) => `function f() { ${a} { ${b} } }`,
  (a: string, b: string) => `if (1) ${b.startsWith('function') ? b : `{ ${b} }`} ${a}`,
  (a: string, b: string) => `switch (0) { case 0: ${a} case 1: ${b} }`,
  (a: string, b: string) => `switch (0) { case 0: ${a} default: { ${b} } }`,
  (a: string, b: string) => `L: ${a} ${b}`,
  (a: string, b: string) => `L: { ${a} } M: ${b}`,
];
/** One name against what binds it without a declaration statement. */
const BINDINGS = [
  (n: string, d: string) => `function f(${n}) { ${d} }`,
  (n: string, d: string) => `function f(${n}) { { ${d} } }`,
  (n: string, d: string) => `(${n}) => { ${d} }`,
  (n: string, d: string) => `function f(...${n}) { ${d} }`,
  (n: string, d: string) => `try {} catch (${n}) { ${d} }`,
  (n: string, d: string) => `try {} catch ([${n}]) { ${d} }`,
  (n: string, d: string) => `try {} catch (${n}) { { ${d} } }`,
  (n: string, d: string) => `for (let ${n}; ;) { ${d} }`,
  (n: string, d: string) => `for (let ${n} of []) { ${d} }`,
  (n: string, d: string) => `for (var ${n} in {}) { ${d} }`,
  (n: string, d: string) => `for (const ${n} in {}) ${d.startsWith('var') ? d : `{ ${d} }`}`,
  (n: string, d: string) => `(function ${n}() { ${d} })`,
  (n: string, d: string) => `(class ${n} { m() { ${d} } })`,
  (n: string, d: string) => `${n}: ${n}: ;${d}`,
  (n: string, d: string) => `${n}: { ${d} }`,
];

function programs(): string[] {
  const out: string[] = [];
  for (const name of NAMES)
    for (const a of DECLARATIONS) {
      for (const b of DECLARATIONS) for (const place of PLACES) out.push(place(a(name), b(name)));
      for (const bind of BINDINGS) out.push(bind(name, a(name)));
      out.push(
        `import { ${name} } from 'm'; ${a(name)}`,
        `import ${name} from 'm'; { ${a(name)} }`,
      );
      out.push(`import * as ${name} from 'm'; export { ${name} }; ${a(name)}`);
    }
  out.push('export { x }; let y;', 'export { x }; var x;', 'export { x as y }; function x(){}');
  return out;
}

describe("acorn's parse with its scopes' names in a Set", () => {
  const all = programs();
  it.each([
    ['script', ''],
    ['script', '"use strict";'],
    ['module', ''],
  ] as const)('is acorn on declarations of one name, a %s %s', (sourceType, head) => {
    const differ = all
      .map((code) => head + code)
      .filter(
        (code) =>
          JSON.stringify(outcome(parse, code, sourceType)) !==
          JSON.stringify(outcome(acorn.parse, code, sourceType)),
      );
    expect(differ).toEqual([]);
  });

  it('reads the corpus as both kinds of outcome', () => {
    const verdicts = all.map((code) => 'type' in (outcome(parse, code, 'script') as object));
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
  });

  afterEach(() => vi.restoreAllMocks());

  it("finds a scope's names without a search of acorn's arrays", () => {
    const code = `{ ${Array.from({ length: 1000 }, (_, i) => `const v${i} = 1; var w${i}; function f${i}(){}`).join('\n')} }`;
    const searches = (read: Parse) => {
      const spies = (
        ['indexOf', 'lastIndexOf', 'includes', 'some', 'find', 'findIndex'] as const
      ).map((method) => vi.spyOn(Array.prototype, method));
      read(code, { ecmaVersion: 'latest' });
      const count = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      vi.restoreAllMocks();
      return count;
    };
    // acorn's own arrays: a search per name and scope.
    expect(searches(acorn.parse)).toBeGreaterThan(3000);
    expect(searches(parse)).toBeLessThan(10);
  });
});
