/** What GNU find reports before it visits anything; status 1. */
export class FindUsageError extends Error {}

/** `T`: a primary. */
export type Expression<T> =
  | T
  | { readonly kind: 'not'; readonly of: Expression<T> }
  | {
      readonly kind: 'and' | 'or' | 'list';
      readonly left: Expression<T>;
      readonly right: Expression<T>;
    };

export type Token<T> =
  | { readonly kind: 'primary'; readonly of: T }
  | { readonly kind: 'not' | 'open'; readonly word: string }
  | { readonly kind: 'close' }
  | { readonly kind: 'and' | 'or' | 'list'; readonly word: string };

const TOO_MANY = "you have too many ')'";

/** `print`: done with a file when the expression has no action of its own, else `undefined`. */
export function expressionOf<T>(tokens: readonly Token<T>[], print: T | undefined): Expression<T> {
  if (print === undefined) {
    check(tokens, false);
    return group(tokens.values());
  }
  if (tokens.length === 0) return print;
  check(tokens, true);
  // These two are plain tokens: a `)` and a later `(` of the words may pair with them.
  const whole: Token<T>[] = [
    { kind: 'open', word: '(' },
    ...tokens,
    { kind: 'close' },
    { kind: 'primary', of: print },
  ];
  return group(whole.values());
}

/** Throws the first mistake. `enclosed`: parentheses stand around the tokens. */
function check<T>(tokens: readonly Token<T>[], enclosed: boolean): void {
  const outside = enclosed ? 1 : 0;
  let depth = outside;
  // The word that asks for an operand, '' at the start; `undefined` after an operand.
  let asking: string | undefined = enclosed ? '(' : '';
  for (const token of tokens) {
    switch (token.kind) {
      case 'primary':
        asking = undefined;
        break;
      case 'not':
        asking = token.word;
        break;
      case 'open':
        depth++;
        asking = token.word;
        break;
      case 'close':
        if (asking === '(') {
          throw new FindUsageError('invalid expression; empty parentheses are not allowed.');
        }
        if (asking) throw new FindUsageError(`expected an expression between '${asking}' and ')'`);
        if (depth === 0) throw new FindUsageError(TOO_MANY);
        depth--;
        break;
      default:
        if (asking !== undefined) {
          throw new FindUsageError(
            `invalid expression; you have used a binary operator '${token.word}' with nothing before it.`,
          );
        }
        asking = token.word;
    }
  }
  if (asking === '(') {
    throw new FindUsageError(
      "invalid expression; expected to find a ')' but didn't see one. " +
        "Perhaps you need an extra predicate after '('",
    );
  }
  if (asking !== undefined) {
    throw new FindUsageError(
      enclosed ? `expected an expression after '${asking}'` : 'invalid expression',
    );
  }
  if (depth > outside) {
    throw new FindUsageError(
      "invalid expression; I was expecting to find a ')' somewhere but did not see one.",
    );
  }
  if (depth < outside) throw new FindUsageError(TOO_MANY);
}

/** Reads checked tokens up to the `)` of the group, or to the end. */
function group<T>(tokens: Iterator<Token<T>>): Expression<T> {
  const lists: Expression<T>[] = [];
  let ors: Expression<T>[] = [];
  let ands: Expression<T>[] = [];
  let negated = false;
  const operand = (of: Expression<T>): void => {
    ands.push(negated ? { kind: 'not', of } : of);
    negated = false;
  };
  const endOr = (): void => {
    ors.push(joined('and', ands));
    ands = [];
  };
  const endList = (): void => {
    endOr();
    lists.push(joined('or', ors));
    ors = [];
  };
  for (let next = tokens.next(); !next.done; next = tokens.next()) {
    const token = next.value;
    if (token.kind === 'close') break;
    if (token.kind === 'primary') operand(token.of);
    else if (token.kind === 'open') operand(group(tokens));
    else if (token.kind === 'not') negated = !negated;
    else if (token.kind === 'or') endOr();
    else if (token.kind === 'list') endList();
    // `and` says no more than two operands side by side.
  }
  endList();
  return joined('list', lists);
}

function joined<T>(kind: 'and' | 'or' | 'list', parts: readonly Expression<T>[]): Expression<T> {
  return parts.reduce((left, right) => ({ kind, left, right }));
}
