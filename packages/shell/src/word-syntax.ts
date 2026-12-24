/** The words of script-syntax.ts: quotes, `$…` in all its forms, backticks; and what a parse error says. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import {
  type Dialect,
  PLACE,
  type Part,
  type Program,
  type Redirect,
  type Word,
} from './script-tree.ts';

/** A line's refusals: the feature named, and what to do meanwhile. */
const LINE_GAPS: Readonly<Record<string, readonly [feature: string, hint: string]>> = {
  compound: [
    'compound-command',
    'select, [[ … ]] and time are not supported yet — use case, if, for, while and [ … ], or a node script',
  ],
  builtin: [
    'builtin',
    'this shell builtin (exec, trap, wait, alias, declare, …) is not implemented yet — use a node script',
  ],
  option: ['builtin-option', 'this use of a shell builtin is not implemented yet'],
  disown: ['builtin', 'leave it out — a job started with & already outlives its line'],
  parameter: [
    'parameter-expansion',
    '${!NAME}, ${NAME@Q}, ${NAME~} and ${ command; } are not supported yet',
  ],
  special: ['special-parameter', '$$ and $- have no value here'],
  array: ['array', 'arrays are not supported yet'],
  'ansi-c': ['ansi-c-quoting', "$'…' is not supported yet — use printf"],
  process: [
    'process-substitution',
    'process substitution is not supported — write the output to a file first',
  ],
  fd: ['fd-redirect', '<>, {fd}> and moving a descriptor (2>&1-) are not supported'],
  background: ['background', 'background execution is prohibited'],
  nesting: ['nesting', 'the line nests too deep'],
};

export class ScriptSyntaxError extends SyntaxError {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message);
  }
}
/** The input ends inside a construct: more text can complete it. */
export class UnfinishedInput extends ScriptSyntaxError {}

export interface Heredoc {
  readonly at: number;
  readonly redirect: Redirect;
  readonly delimiter: string;
  readonly literal: boolean;
  readonly strip: boolean;
}

const boundary = /[ \t\n;|&<>()]/u;
// For `lexeme`: each start of a match is one too.
const BARE_NAME = /^(?:[a-zA-Z_]\w*|[0-9@?#*!$-])$/u;
const NAME = /^(?:[a-zA-Z_]\w*|\d+|[@*#?$!-])$/u;
const OPERATOR = /^(?::?[-=?+]|##?|%%?|:|\/\/?|\^\^?|,,?|[@~])$/u;
const FILE_NAME = /^(?:[a-zA-Z_]\w*|0|[1-9]\d{0,8}|[@?#*])$/u;

/** What is read as one text: a here-document's body, `$((…))`, or the operand of `${x…}`. */
interface Inside {
  readonly kind: 'body' | 'arithmetic' | 'operand';
  /** Double-quoted from its start. */
  readonly quoted: boolean;
  /** Ends before one of these, outside quotes and the parentheses it opened. */
  readonly stops: string;
  /** A `/` it starts with is no stop. */
  readonly slash?: boolean;
}

export abstract class WordSyntax {
  readonly warnings: string[] = [];
  /** Complete to run, but the input ends on a `\\` or inside a heredoc body. */
  unfinished = false;
  protected i = 0;
  /** Open `$(`s. */
  protected substituting = 0;
  /** Heredocs whose bodies start at the next newline. */
  protected heredocs: Heredoc[] = [];
  constructor(
    protected readonly source: string,
    protected readonly path: string,
    protected depth: number,
    protected readonly dialect: Dialect = 'file',
    protected readonly background = true,
    /** The line of the whole text that `source` starts on. */
    private readonly first = 1,
  ) {}

  /** The program of a `$(`, up to its `)` and past it. */
  protected abstract substitution(): Program;
  /** The program that is all of `source`, read as this one is. */
  protected abstract nestedProgram(source: string, at: number): Program;

  protected line(at: number): number {
    return this.first - 1 + this.source.slice(0, at).split('\n').length;
  }
  protected location(at: number): string {
    return `${this.path}:${this.line(at)}`;
  }
  protected syntax(why: string, at: number): never {
    throw new ScriptSyntaxError(`shell.script.syntax: ${this.location(at)}: ${why}`, this.line(at));
  }
  protected unterminated(why: string, closing: string, at: number): never {
    if (this.dialect === 'file') this.syntax(why, at);
    throw new UnfinishedInput(
      `shell: unexpected EOF while looking for matching \`${closing}'`,
      this.line(at),
    );
  }
  protected gap(name: string, what: string, at: number): never {
    if (this.dialect === 'file')
      throw new NotImplementedError(`shell.script.${name}`, `${this.location(at)}: ${what}`);
    const [feature, hint] = LINE_GAPS[name]!;
    const where = this.path === '' ? '' : `${this.path}: line ${this.line(at)}: `;
    throw new NotImplementedError(`shell.${feature}`, `${where}\`${what}\`: ${hint}`);
  }
  protected get char(): string {
    return this.source[this.i] ?? '';
  }
  protected continuations(): void {
    while (this.source.startsWith('\\\n', this.i)) this.i += 2;
  }
  /** The longest text `pattern` matches here, read past it; a `\\⏎` in it is not there. */
  private lexeme(pattern: RegExp): string {
    let text = '';
    for (;;) {
      this.continuations();
      if (!this.char || !pattern.test(text + this.char)) return text;
      text += this.char;
      this.i++;
    }
  }

  protected word(inside?: Inside): Word {
    const at = this.i;
    const parts: Part[] = [];
    const outer = inside?.quoted ?? false;
    /** `"` is itself. */
    const plain =
      inside?.kind === 'body' || (inside?.kind === 'arithmetic' && this.dialect !== 'bash');
    const escapes = `\\\`$${plain ? '' : '"'}${inside?.kind === 'operand' ? '}' : ''}`;
    const sums = inside?.kind === 'arithmetic';
    let inner = false;
    /** bash: past a `'` of `"${x-'…'}"`, itself a character that hides `}` up to the next one. */
    let hidden = -1;
    const hides = inside?.kind === 'operand' && outer && this.dialect === 'bash';
    let level = 0;
    let opening = at;
    let quotedStart = 0;
    let raw = '';
    let from = at;
    const literal = (text: string, quoted: boolean) => {
      const last = parts.at(-1);
      if (last?.kind === 'literal' && last.quoted === quoted) last.text += text;
      else parts.push({ kind: 'literal', text, quoted });
    };
    const ends = (): boolean => {
      if (!inside) return !inner && boundary.test(this.char);
      return (
        !inner &&
        hidden < 0 &&
        level === 0 &&
        inside.stops.includes(this.char) &&
        !(inside.slash && this.char === '/' && this.i === at)
      );
    };
    while (this.char && !ends()) {
      const double = outer || inner;
      const start = this.i;
      const c = this.source[this.i++]!;
      if (c === '$') this.continuations();
      if (hides && !inner && c === "'") {
        hidden = hidden < 0 ? start : -1;
        literal(c, true);
      } else if (c === '"' && hidden >= 0) {
        // Taken out, and opens nothing.
      } else if (c === '"' && !plain) {
        inner = !inner;
        if (inner) {
          opening = start;
          quotedStart = parts.length;
        } else if (parts.length === quotedStart) literal('', true);
      } else if (c === "'" && (!double || (sums && !inner && this.dialect === 'bash'))) {
        const end = this.source.indexOf("'", this.i);
        if (end < 0) this.unterminated('unterminated single quote', "'", start);
        // No quote to an expression, but bash looks for its end past them.
        literal(double ? this.source.slice(start, end + 1) : this.source.slice(this.i, end), true);
        this.i = end + 1;
      } else if (c === '\\') {
        const next = this.char;
        if (next === '\n') {
          raw += this.source.slice(from, start);
          from = ++this.i;
        } else if (!next || (double && !escapes.includes(next))) {
          if (!next && inside?.kind !== 'body') this.unfinished = true;
          literal(c, double || !next);
          // `\'` opens nothing.
          if (hides && !inner && hidden < 0 && next === "'") literal(this.source[this.i++]!, true);
        } else {
          literal(next, true);
          this.i++;
        }
      } else if (c === '`') {
        const body = this.backticks(start, double && !plain);
        parts.push({ kind: 'substitution', quoted: double, body });
      } else if (c === '$' && this.char === '(') {
        this.i++;
        this.continuations();
        const expression = this.char === '(' ? this.arithmetic(start) : undefined;
        if (expression) parts.push({ kind: 'arithmetic', quoted: double, expression });
        else parts.push({ kind: 'substitution', quoted: double, body: this.substitution() });
      } else if (
        c === '$' &&
        (!double || (hides && !inner && hidden < 0)) &&
        this.dialect === 'bash' &&
        this.char === "'"
      ) {
        this.gap('ansi-c', "$'", start);
      } else if (c === '$' && !double && this.dialect === 'bash' && this.char === '"') {
        // A locale string: untranslated, it is the double-quoted text.
      } else if (c === '$') {
        const part = this.parameter(start, double);
        if (part) parts.push(part);
        else literal(c, double);
      } else {
        if (sums && !inner) level += c === '(' ? 1 : c === ')' ? -1 : 0;
        literal(c, double);
      }
    }
    if (inner) this.unterminated('unterminated double quote', '"', opening);
    if (hidden >= 0) this.unterminated('unterminated single quote', "'", hidden);
    return { at, raw: raw + this.source.slice(from, this.i), parts };
  }

  /** At the second `(` of `((`: the expression, past its `))`. bash: `undefined`, nothing read, when they are commands' own. */
  protected arithmetic(start: number): Word | undefined {
    if (this.dialect === 'file') this.gap('arithmetic', '$((', start);
    const from = this.i++;
    const expression = this.word({ kind: 'arithmetic', quoted: true, stops: ')' });
    if (!this.char) this.unterminated('missing ))', ')', start);
    this.i++;
    // `((a)\⏎)` that starts a command is two subshells.
    if (this.source[start] === '$') this.continuations();
    if (this.char === ')') {
      this.i++;
      return this.noElement(expression, start);
    }
    if (this.dialect !== 'bash')
      throw new (this.source[this.i] ? ScriptSyntaxError : UnfinishedInput)(
        "shell: syntax error: Missing '))'",
        this.line(this.i),
      );
    if (!this.char) this.unterminated('missing ))', ')', start);
    this.i = from;
    return undefined;
  }

  /** No arrays: `a[0]` in an expression bash reads. `start`: of what the refusal names. */
  protected noElement(expression: Word, start: number): Word {
    const element = (part: Part): boolean =>
      part.kind === 'literal' && /[a-zA-Z_]\w*\[/u.test(part.text);
    if (this.dialect === 'bash' && expression.parts.some(element))
      this.gap('array', this.source.slice(start, this.i), start);
    return expression;
  }

  private parameter(start: number, quoted: boolean): Part | undefined {
    if (this.char === '{') {
      this.i++;
      this.continuations();
      return this.dialect === 'file'
        ? { kind: 'parameter', name: this.fileName(start), quoted }
        : this.braced(start, quoted);
    }
    const name = this.lexeme(BARE_NAME);
    if (!name) return;
    const bare = /^[a-zA-Z_]/u.test(name);
    this.special(name, `$${name}`, start);
    return { kind: 'parameter', name, quoted, bare };
  }

  /** A sh file's `${NAME}`. */
  private fileName(start: number): string {
    const end = this.source.indexOf('}', this.i);
    if (end < 0) this.unterminated('missing }', '}', start);
    const name = this.source.slice(this.i, end).replaceAll('\\\n', '');
    this.i = end + 1;
    const what = this.source.slice(start, this.i);
    if (!FILE_NAME.test(name)) this.gap('parameter', what, start);
    this.special(name, what, start);
    return name;
  }

  /** Special parameters without a value here; a sh file's `$*` too. */
  private special(name: string, what: string, at: number): void {
    const file = this.dialect === 'file';
    if (/^[$-]$/u.test(name) || (/^[!*]$/u.test(name) && file))
      this.gap(file ? 'parameter' : 'special', what, at);
  }

  /** `${` is read. */
  private braced(start: number, quoted: boolean): Part {
    const bash = this.dialect === 'bash';
    const rest = this.source.slice(this.i);
    if (bash && /^[ \t\n|]/u.test(rest)) this.lacks(start, 'parameter');
    const sized = /^#([a-zA-Z_]\w*\[[^\]]*\]?)/u.exec(rest)?.[1];
    if (bash && sized && !PLACE.test(sized)) this.lacks(start, 'array');
    // `${#x}`; not `${#}`, `${#-x}`.
    const from = this.i;
    let name = '';
    if (this.char === '#') {
      this.i++;
      name = this.parameterName();
    }
    const length = name !== '' && this.char === '}';
    if (!length) {
      this.i = from;
      name = this.parameterName();
    }
    if (bash && name === '!' && /[\w@*#]/u.test(this.char)) this.lacks(start, 'parameter');
    if (bash && name && this.char === '[') this.lacks(start, 'array');
    const op = length ? ({ kind: 'length' } as const) : name ? this.operation(start, quoted) : null;
    if (op === null) {
      this.word({ kind: 'operand', quoted, stops: '}' });
      this.close(start);
      return { kind: 'bad', raw: this.source.slice(start, this.i), quoted };
    }
    if (op?.kind === 'default' && op.test === '=' && name.endsWith(']')) this.lacks(start, 'array');
    this.close(start);
    this.special(name, this.source.slice(start, this.i), start);
    return { kind: 'parameter', name, quoted, ...(op ? { op } : {}) };
  }
  private parameterName(): string {
    const name = this.lexeme(NAME);
    const first = `${name}[0]`;
    if (this.dialect !== 'bash' || !PLACE.test(first) || !this.source.startsWith('[0]', this.i))
      return name;
    this.i += 3;
    return first;
  }
  private close(start: number): void {
    if (this.char !== '}') this.unterminated('missing }', '}', start);
    this.i++;
  }
  private lacks(start: number, name: 'parameter' | 'array'): never {
    const end = this.source.indexOf('}', this.i);
    this.gap(name, this.source.slice(start, end < 0 ? undefined : end + 1), start);
  }

  /** What follows the name, its `}` left; `null`: no expansion of this shell's. */
  private operation(start: number, quoted: boolean) {
    if (this.char === '}') return undefined;
    const token = this.lexeme(OPERATOR);
    if (!token || (this.dialect !== 'bash' && !/[-=?+#%]/u.test(token))) return null;
    if (this.dialect !== 'bash' && token.startsWith('/')) return null;
    if (token === ':' && this.char === '}') return null;
    const operand = (stops = '}', slash = false): Word =>
      this.word({ kind: 'operand', quoted: false, stops, slash });
    switch (token[0]) {
      case '#':
      case '%':
        return {
          kind: 'trim',
          side: token[0],
          longest: token.length === 2,
          pattern: operand(),
        } as const;
      case '/': {
        const all = token === '//';
        // `${x////.}`: the pattern is `/`.
        const pattern = operand('/}', all);
        if (this.char !== '/') return { kind: 'replace', all, pattern } as const;
        this.i++;
        return { kind: 'replace', all, pattern, by: operand() } as const;
      }
      case '^':
      case ',':
        return {
          kind: 'case',
          upper: token[0] === '^',
          all: token.length === 2,
          pattern: operand(),
        } as const;
      case '@':
      case '~':
        return this.lacks(start, 'parameter');
    }
    if (token === ':') {
      const expression = (stops: string): Word =>
        this.noElement(this.word({ kind: 'arithmetic', quoted: true, stops }), start);
      const offset = expression(':}');
      if (this.char !== ':') return { kind: 'substring', offset } as const;
      this.i++;
      return { kind: 'substring', offset, length: expression('}') } as const;
    }
    return {
      kind: 'default',
      test: token.at(-1) as '-' | '=' | '?' | '+',
      empty: token.length === 2,
      // bash reads the message of `"${x?…}"` as if outside the quotes.
      word: this.word({
        kind: 'operand',
        quoted: quoted && !(token.endsWith('?') && this.dialect === 'bash'),
        stops: '}',
      }),
    } as const;
  }

  private backticks(start: number, double: boolean): Program {
    let body = '';
    while (this.char) {
      const c = this.source[this.i++]!;
      if (c === '`') return this.nestedProgram(body, start);
      if (
        c === '\\' &&
        (this.char === '\n' || '\\`$'.includes(this.char) || (double && this.char === '"'))
      ) {
        if (this.char !== '\n') body += this.char;
        this.i++;
      } else body += c;
    }
    this.unterminated('unterminated backtick', '`', start);
  }
}
