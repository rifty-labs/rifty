/** Status 2. */
export class TestError extends Error {}

export interface Operators {
  isUnary(word: string): boolean;
  isBinary(word: string): boolean;
  /** Both may throw a TestError of their own. */
  unary(operator: string, operand: string): boolean;
  binary(left: string, operator: string, right: string): boolean;
}

/**
 * `test` of bash 5. In parentheses it is 5.2's (and dash's): 5.3 takes a lone word there for the
 * expression's first (`'' -o ( a )` is false). `bracket`: the line was `[ … ]`, `words` are those
 * between.
 */
export function bashTest(
  words: readonly string[],
  operators: Operators,
  bracket: boolean,
): boolean {
  const [first = '', second = '', third = ''] = words;
  const last = words.at(-1);
  switch (words.length) {
    case 0:
      return false;
    case 1:
      return first !== '';
    case 2:
      if (first === '!') return second === '';
      if (operators.isUnary(first)) return operators.unary(first, second);
      throw new TestError(`${first}: unary operator expected`);
    case 3:
      if (operators.isBinary(second)) return operators.binary(first, second, third);
      if (second === '-a') return first !== '' && third !== '';
      if (second === '-o') return first !== '' || third !== '';
      if (first === '!') return !bashTest(words.slice(1), operators, bracket);
      if (first === '(' && last === ')') return second !== '';
      throw new TestError(`${second}: binary operator expected`);
    case 4:
      if (first === '!') return !bashTest(words.slice(1), operators, bracket);
      if (first === '(' && last === ')') return bashTest(words.slice(1, -1), operators, bracket);
  }
  return evaluated(words, operators, bracket ? ']' : undefined);
}

/** `end`: what stands after the words. */
function evaluated(
  words: readonly string[],
  operators: Operators,
  end: string | undefined,
): boolean {
  let at = 0;

  const simple = (): boolean => {
    const [first, second = '', third] = words.slice(at, at + 3);
    if (first === undefined) throw new TestError('argument expected');
    if (third !== undefined && operators.isBinary(second)) {
      at += 3;
      return operators.binary(first, second, third);
    }
    if (at + 1 < words.length && operators.isUnary(first)) {
      at += 2;
      return operators.unary(first, second);
    }
    at++;
    return first !== '';
  };

  // `either`: of the parts of `-o` before; `both`: of `-a`; `wanted`: what the operand has to be.
  const start = { either: false, both: true, wanted: true };
  const outer: (typeof start)[] = [];
  let group = { ...start };
  for (;;) {
    for (; words[at] === '!' || words[at] === '('; at++) {
      if (words[at] === '!') {
        group.wanted = !group.wanted;
      } else {
        outer.push(group);
        group = { ...start };
      }
    }
    let value = simple();
    // After an operand; a `)` makes its group one.
    for (;;) {
      group.both &&= value === group.wanted;
      group.wanted = true;
      const next = words[at++];
      if (next === '-a') break;
      group.either ||= group.both;
      group.both = true;
      if (next === '-o') break;
      value = group.either;
      const around = outer.pop();
      if (!around) {
        if (next === undefined) return value;
        throw new TestError(
          next.startsWith('-') ? `syntax error: \`${next}' unexpected` : 'too many arguments',
        );
      }
      if (next !== ')') {
        const found = next ?? end;
        throw new TestError(`\`)' expected${found === undefined ? '' : `, found ${found}`}`);
      }
      group = around;
    }
  }
}
