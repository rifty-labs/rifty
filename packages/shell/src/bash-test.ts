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
 * expression's first (`'' -o ( a )` is false).
 */
export function bashTest(words: readonly string[], operators: Operators): boolean {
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
      if (first === '!') return !bashTest(words.slice(1), operators);
      if (first === '(' && last === ')') return second !== '';
      throw new TestError(`${second}: binary operator expected`);
    case 4:
      if (first === '!') return !bashTest(words.slice(1), operators);
      if (first === '(' && last === ')') return bashTest(words.slice(1, -1), operators);
  }
  return evaluated(words, operators);
}

function evaluated(words: readonly string[], operators: Operators): boolean {
  let at = 0;

  // No short circuit: the errors of every part show.
  const expression = (): boolean => {
    let either = false;
    let both = true;
    for (;;) {
      both = operand() && both;
      const next = words[at];
      if (next !== '-a') {
        either ||= both;
        if (next !== '-o') return either;
        both = true;
      }
      at++;
    }
  };

  const operand = (): boolean => {
    let wanted = true;
    for (; words[at] === '!'; at++) wanted = !wanted;
    return value() === wanted;
  };

  const value = (): boolean => {
    const [first, second = '', third] = words.slice(at, at + 3);
    if (first === undefined) throw new TestError('argument expected');
    if (first === '(') {
      at++;
      const inner = expression();
      const close = words[at++];
      if (close === ')') return inner;
      throw new TestError(`\`)' expected${close === undefined ? '' : `, found ${close}`}`);
    }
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

  const answer = expression();
  const extra = words[at];
  if (extra === undefined) return answer;
  throw new TestError(
    extra.startsWith('-') ? `syntax error: \`${extra}' unexpected` : 'too many arguments',
  );
}
