import * as acorn from 'acorn';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MANY_NAMES, parse } from './acorn-parse.ts';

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

/** One name in a scope of `size` others, on both sides of the size that puts a scope's names in a `Map`. */
function crowded(size: number): string[] {
  const out: string[] = [];
  const kinds = [
    (n: string) => `let ${n};`,
    (n: string) => `var ${n};`,
    (n: string) => `function ${n}(){}`,
  ];
  for (const kind of kinds) {
    const crowd = Array.from({ length: size }, (_, i) => kind(`v${i}`)).join(' ');
    for (const name of NAMES.slice(0, 3))
      for (const b of DECLARATIONS.map((declare) => declare(name))) {
        for (const a of kinds.map((declare) => declare(name)))
          out.push(
            `${a} ${crowd} ${b}`,
            `{ ${a} ${crowd} ${b} }`,
            `{ ${crowd} ${a} ${b} }`,
            `{ ${a} ${crowd} { ${b} } }`,
            `function f() { { ${a} ${crowd} } ${b} }`,
          );
        out.push(`{ ${crowd} ${b} } ${b}`, `try {} catch (${name}) { ${crowd} ${b} }`);
        out.push(`try {} catch ([${name}]) { ${crowd} ${b} }`);
      }
  }
  const constCrowd = Array.from({ length: size }, (_, i) => `const v${i} = ${i};`).join(' ');
  const allExports = Array.from({ length: size }, (_, i) => `v${i}`).join(', ');
  out.push(
    `${constCrowd} export { ${allExports} };`,
    `export { ${allExports} }; ${constCrowd}`,
    `${constCrowd} export { v0, v0 };`,
    `${constCrowd} export { __proto__, constructor, toString, hasOwnProperty, valueOf };`,
    `${constCrowd} const __proto__ = 1, constructor = 2, toString = 3, hasOwnProperty = 4, valueOf = 5; export { __proto__, constructor, toString, hasOwnProperty, valueOf };`,
  );
  return out;
}

describe("acorn's parse with its scopes' names in a Map", () => {
  const all = programs();
  const differing = (codes: string[], sourceType: 'script' | 'module') =>
    codes.filter(
      (code) =>
        JSON.stringify(outcome(parse, code, sourceType)) !==
        JSON.stringify(outcome(acorn.parse, code, sourceType)),
    );
  it.each([
    ['script', ''],
    ['script', '"use strict";'],
    ['module', ''],
  ] as const)('is acorn on declarations of one name, a %s %s', (sourceType, head) => {
    expect(
      differing(
        all.map((code) => head + code),
        sourceType,
      ),
    ).toEqual([]);
  });

  it.each([-1, 0, 1])('is acorn on a scope of MANY_NAMES + %i names', (more) => {
    const codes = crowded(MANY_NAMES + more);
    expect(differing(codes, 'script')).toEqual([]);
    expect(differing(codes, 'module')).toEqual([]);
  });

  it('reads the corpus as both kinds of outcome', () => {
    const verdicts = all.map((code) => 'type' in (outcome(parse, code, 'script') as object));
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
  });

  afterEach(() => vi.restoreAllMocks());

  it("searches acorn's arrays only while a scope has few names", () => {
    /** Names read by the searches of one parse. */
    const searched = (read: Parse, names: number) => {
      const code = `{ ${Array.from({ length: names }, (_, i) => `const v${i} = 1; var w${i}; function f${i}(){}`).join('\n')} }`;
      let count = 0;
      for (const method of ['indexOf', 'lastIndexOf', 'includes', 'some', 'find', 'findIndex']) {
        const own = Reflect.get(Array.prototype, method);
        vi.spyOn(Array.prototype, method as 'indexOf').mockImplementation(function (
          this: unknown[],
          ...args
        ) {
          count += this.length;
          return Reflect.apply(own, this, args);
        });
      }
      read(code, { ecmaVersion: 'latest' });
      vi.restoreAllMocks();
      return count;
    };
    expect(searched(acorn.parse, 2000)).toBeGreaterThan(3 * searched(acorn.parse, 1000));
    expect(searched(parse, 2000)).toBe(searched(parse, 1000));
    // Ordinary code pays nothing: its scopes are acorn's own.
    expect(searched(parse, 10)).toBe(searched(acorn.parse, 10));
  });
});
