/** `$((…))`, `((…))`: 64-bit integers, as bash 5 (names that hold expressions, `++`, `**`, `,`, `base#n`) or dash. */

export class ArithmeticError extends Error {}

export interface Variables {
  /** `undefined`: unset. */
  get(name: string, index?: bigint): string | undefined;
  set(name: string, value: string, index?: bigint): void;
}

const MAX = 2n ** 63n - 1n;
const wrap = (n: bigint): bigint => BigInt.asIntN(64, n);
const bit = (truth: boolean): bigint => (truth ? 1n : 0n);

const BINARY: Readonly<Record<string, (a: bigint, b: bigint) => bigint>> = {
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '<<': (a, b) => a << BigInt.asUintN(6, b),
  '>>': (a, b) => a >> BigInt.asUintN(6, b),
  '<': (a, b) => bit(a < b),
  '<=': (a, b) => bit(a <= b),
  '>': (a, b) => bit(a > b),
  '>=': (a, b) => bit(a >= b),
  '==': (a, b) => bit(a === b),
  '!=': (a, b) => bit(a !== b),
  '&': (a, b) => a & b,
  '^': (a, b) => a ^ b,
  '|': (a, b) => a | b,
};
/** Loosest first; `&&` and `||` skip their right side. */
const LEVELS = [
  ['||'],
  ['&&'],
  ['|'],
  ['^'],
  ['&'],
  ['==', '!='],
  ['<', '<=', '>', '>='],
  ['<<', '>>'],
  ['+', '-'],
  ['*', '/', '%'],
] as const;
const ASSIGN = /^(?:[*/%+\-&^|]|<<|>>)?=(?!=)/u;
/** `5--n`: no minus and a sign, an error. */
const STEP = /^(?:\+\+|--)\s*[a-zA-Z_]/u;
const OPERATOR = /^(?:<<|>>|<=|>=|==|!=|&&|\|\||[-+*/%<>&^|])/u;

export function evaluate(text: string, bash: boolean, variables: Variables, depth = 0): bigint {
  return new Evaluation(text, bash, variables, depth).run();
}

class Evaluation {
  private i = 0;
  /** Where the last token read starts. */
  private last = 0;
  constructor(
    private readonly text: string,
    private readonly bash: boolean,
    private readonly variables: Variables,
    private readonly depth: number,
  ) {}

  run(): bigint {
    this.blanks();
    if (this.bash && this.rest === '') return 0n;
    const value = this.comma(true);
    if (this.rest !== '') {
      if (!this.bash) this.fail('expecting EOF');
      if (this.rest.startsWith('=')) this.fail('attempted assignment to non-variable');
      this.fail(
        /^[\w()]/u.test(this.rest) || STEP.test(this.rest)
          ? 'arithmetic syntax error in expression'
          : 'arithmetic syntax error: invalid arithmetic operator',
      );
    }
    return value;
  }

  private get rest(): string {
    return this.text.slice(this.i);
  }
  private blanks(): void {
    while (/^\s/u.test(this.rest)) this.i++;
  }
  private eat(token: string): boolean {
    if (!this.rest.startsWith(token)) return false;
    this.advance(token.length);
    return true;
  }
  private advance(length: number): void {
    this.last = this.i;
    this.i += length;
    this.blanks();
  }
  private fail(
    why: string,
    token = this.text.slice(this.rest === '' ? this.last : this.i),
    text = this.text,
  ): never {
    throw new ArithmeticError(
      this.bash
        ? `${text.trimStart()}: ${why} (error token is "${token}")`
        : `arithmetic expression: ${why}: "${this.text}"`,
    );
  }

  private comma(live: boolean): bigint {
    let value = this.assignment(live);
    while (this.bash && this.eat(',')) value = this.assignment(live);
    return value;
  }

  private subscript(live: boolean): bigint | undefined {
    if (!this.bash || !this.eat('[')) return;
    const index = this.comma(live);
    if (!this.eat(']')) this.fail('bad array subscript');
    return index;
  }

  private assignment(live: boolean): bigint {
    const name = /^[a-zA-Z_]\w*/u.exec(this.rest)?.[0];
    let after = name && this.rest.slice(name.length).trimStart();
    // Look past a possible index without evaluating it twice (a[i++] += n).
    if (this.bash && after?.startsWith('[')) {
      let depth = 1;
      let end = 1;
      while (depth && end < after.length) {
        const c = after[end++];
        depth += c === '[' ? 1 : c === ']' ? -1 : 0;
      }
      after = after.slice(end).trimStart();
    }
    const op = after && ASSIGN.exec(after)?.[0];
    if (!name || !op) return this.conditional(live);
    this.advance(name.length);
    const index = this.subscript(live);
    const before = this.bash && live && op !== '=' ? this.value(name, index) : 0n;
    this.advance(op.length);
    const from = this.i;
    const right = this.assignment(live);
    if (!live) return 0n;
    const value =
      op === '='
        ? right
        : this.apply(op.slice(0, -1), this.bash ? before : this.value(name), right, from);
    this.variables.set(name, String(value), index);
    return value;
  }

  private conditional(live: boolean): bigint {
    const test = this.binary(0, live);
    if (!this.eat('?')) return test;
    const yes = this.bash ? this.comma(live && test !== 0n) : this.assignment(live && test !== 0n);
    if (!this.eat(':'))
      this.fail(this.bash ? "`:' expected for conditional expression" : "expecting ':'");
    const no = this.conditional(live && test === 0n);
    return test !== 0n ? yes : no;
  }

  private binary(level: number, live: boolean): bigint {
    const operators = LEVELS[level] as readonly string[] | undefined;
    if (!operators) return this.power(live);
    let left = this.binary(level + 1, live);
    for (;;) {
      const op = OPERATOR.exec(this.rest)?.[0];
      if (op === undefined || !operators.includes(op) || ASSIGN.test(this.rest)) return left;
      if (this.bash && STEP.test(this.rest)) return left;
      this.advance(op.length);
      if (op === '&&' || op === '||') {
        const right = this.binary(level + 1, live && (left !== 0n) === (op === '&&'));
        left = bit(op === '&&' ? left !== 0n && right !== 0n : left !== 0n || right !== 0n);
        continue;
      }
      const from = this.i;
      const right = this.binary(level + 1, live);
      left = live ? this.apply(op, left, right, from) : 0n;
    }
  }

  /** `from`: where the right side starts. */
  private apply(op: string, left: bigint, right: bigint, from: number): bigint {
    if (right === 0n && (op === '/' || op === '%'))
      this.fail(this.bash ? 'division by 0' : 'division by zero', this.text.slice(from));
    return wrap(BINARY[op]!(left, right));
  }

  private power(live: boolean): bigint {
    const base = this.unary(live);
    if (!this.bash || !this.eat('**')) return base;
    const exponent = this.power(live);
    if (!live) return 0n;
    if (exponent < 0n) this.fail('exponent less than 0', this.text.slice(this.last));
    // Square and multiply, each step in 64 bits.
    let value = 1n;
    for (let square = base, n = exponent; n > 0n; n >>= 1n, square = wrap(square * square))
      if (n & 1n) value = wrap(value * square);
    return value;
  }

  private unary(live: boolean): bigint {
    const step = this.bash ? /^(\+\+|--)\s*([a-zA-Z_]\w*)/u.exec(this.rest) : null;
    if (step) {
      this.advance(step[0].length);
      const index = this.subscript(live);
      return live ? this.step(step[2]!, step[1]!, index) : 0n;
    }
    if (this.eat('-')) return wrap(-this.unary(live));
    if (this.eat('+')) return this.unary(live);
    if (this.eat('~')) return ~this.unary(live);
    if (this.eat('!')) return bit(this.unary(live) === 0n);
    return this.primary(live);
  }

  private step(
    name: string,
    op: string,
    index: bigint | undefined,
    from = this.value(name, index),
  ): bigint {
    const value = wrap(from + (op === '++' ? 1n : -1n));
    this.variables.set(name, String(value), index);
    return value;
  }

  private primary(live: boolean): bigint {
    if (this.eat('(')) {
      const value = this.comma(live);
      if (!this.eat(')')) this.fail(this.bash ? "missing `)'" : "expecting ')'");
      return value;
    }
    const number = (this.bash ? /^\d[\w#@]*/u : /^(?:0[xX][\da-fA-F]+|0[0-7]*|[1-9]\d*)/u).exec(
      this.rest,
    )?.[0];
    if (number !== undefined) {
      const value = this.bash ? this.number(number) : clamped(number);
      this.advance(number.length);
      return value;
    }
    const name = /^[a-zA-Z_]\w*/u.exec(this.rest)?.[0];
    if (name === undefined)
      this.fail(this.bash ? 'arithmetic syntax error: operand expected' : 'expecting primary');
    this.advance(name.length);
    const index = this.subscript(live);
    if (!live) {
      if (this.bash && !this.eat('++')) this.eat('--');
      return 0n;
    }
    const value = this.value(name, index);
    // `x--1` reads as a step, then `1` has no operator.
    const op = this.bash && ['++', '--'].find((each) => this.rest.startsWith(each));
    if (op) {
      this.advance(2);
      this.step(name, op, index, value);
    }
    return value;
  }

  private value(name: string, index?: bigint): bigint {
    const text = this.variables.get(name, index) ?? '';
    if (/^\s*$/u.test(text)) return 0n;
    if (this.bash) {
      // An expression itself.
      if (this.depth >= NESTED) this.fail('expression recursion level exceeded', name);
      return evaluate(text, true, this.variables, this.depth + 1);
    }
    const [, sign, digits] = /^\s*([-+]?)(0[xX][\da-fA-F]+|0[0-7]*|[1-9]\d*)\s*$/u.exec(text) ?? [];
    const value = digits && (sign === '-' ? -integer(digits) : integer(digits));
    if (typeof value !== 'bigint' || wrap(value) !== value)
      throw new ArithmeticError(`Illegal number: ${text}`);
    return value;
  }

  /** bash: `0x1f`, `017`, `base#digits`. */
  private number(word: string): bigint {
    const [, given, tail] = /^(\d+)#(.*)$/u.exec(word) ?? [];
    const base =
      given !== undefined ? Number(given) : /^0[xX]/u.test(word) ? 16 : word[0] === '0' ? 8 : 10;
    const digits = given !== undefined ? tail! : base === 16 ? word.slice(2) : word;
    // bash's text ends with the number then.
    const wrong = (why: string): never =>
      this.fail(why, word, this.text.slice(0, this.i + word.length));
    if (base < 2 || base > 64) wrong('invalid arithmetic base');
    if (tail === '') wrong('invalid integer constant');
    let value = 0n;
    for (const char of digits) {
      const digit = DIGITS.indexOf(base <= 36 ? char.toLowerCase() : char);
      if (digit < 0 || digit >= base) wrong('value too great for base');
      value = wrap(value * BigInt(base) + BigInt(digit));
    }
    return value;
  }
}

/** bash's is 1024: more than this stack holds. */
const NESTED = 200;
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_';

/** dash: decimal, `0x…` or octal. */
const integer = (digits: string): bigint =>
  BigInt(/^0[0-7]/u.test(digits) ? `0o${digits.slice(1)}` : digits);
/** Written in the expression: past 64 bits the largest. */
const clamped = (digits: string): bigint => {
  const value = integer(digits);
  return value > MAX ? MAX : value;
};
