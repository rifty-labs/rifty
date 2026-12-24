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
  if (print !== undefined && tokens.length === 0) return print;
  // With `print` a `(` stands before the tokens; a `)` among them may close it.
  const outer: Group<T>[] = print === undefined ? [] : [new Group()];
  const outside = outer.length;
  let group = new Group<T>();
  // The word that asks for an operand, '' at the start; `undefined` after an operand.
  let asking: string | undefined = print === undefined ? '' : '(';
  for (const token of tokens) {
    if (token.kind === 'primary') {
      group.operand(token.of);
      asking = undefined;
    } else if (token.kind === 'close') {
      if (asking === '(') {
        throw new FindUsageError('invalid expression; empty parentheses are not allowed.');
      }
      if (asking) throw new FindUsageError(`expected an expression between '${asking}' and ')'`);
      const around = outer.pop();
      if (!around) throw new FindUsageError(TOO_MANY);
      around.operand(group.whole());
      group = around;
    } else {
      if (token.kind === 'open') {
        outer.push(group);
        group = new Group();
      } else if (token.kind === 'not') {
        group.not();
      } else {
        if (asking !== undefined) {
          throw new FindUsageError(
            `invalid expression; you have used a binary operator '${token.word}' with nothing before it.`,
          );
        }
        // `and` says no more than two operands side by side.
        if (token.kind === 'or') group.endOr();
        if (token.kind === 'list') group.endList();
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
      print === undefined ? 'invalid expression' : `expected an expression after '${asking}'`,
    );
  }
  if (outer.length > outside) {
    throw new FindUsageError(
      "invalid expression; I was expecting to find a ')' somewhere but did not see one.",
    );
  }
  if (print === undefined) return group.whole();
  const around = outer.pop();
  if (!around) throw new FindUsageError(TOO_MANY);
  around.operand(group.whole());
  around.operand(print);
  return around.whole();
}

/** What stands between two parentheses, as read so far. */
class Group<T> {
  #lists: Expression<T>[] = [];
  #ors: Expression<T>[] = [];
  #ands: Expression<T>[] = [];
  #negated = false;

  not(): void {
    this.#negated = !this.#negated;
  }

  operand(of: Expression<T>): void {
    this.#ands.push(this.#negated ? { kind: 'not', of } : of);
    this.#negated = false;
  }

  endOr(): void {
    this.#ors.push(joined('and', this.#ands));
    this.#ands = [];
  }

  endList(): void {
    this.endOr();
    this.#lists.push(joined('or', this.#ors));
    this.#ors = [];
  }

  whole(): Expression<T> {
    this.endList();
    return joined('list', this.#lists);
  }
}

function joined<T>(kind: 'and' | 'or' | 'list', parts: readonly Expression<T>[]): Expression<T> {
  return parts.reduce((left, right) => ({ kind, left, right }));
}
