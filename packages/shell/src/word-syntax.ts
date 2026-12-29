/** The words of script-syntax.ts: quotes, `$…` in all its forms, backticks; and what a parse error says. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { ansiQuote } from './ansi-c.ts';
import { type BashRead, checkBashVariable } from './bash-program.ts';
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
    'select and time are not supported yet — use case, if, for, while and [ … ], or a node script',
  ],
  builtin: [
    'builtin',
    'this shell builtin (alias, shopt, …) is not implemented yet — use a node script',
  ],
  option: ['builtin-option', 'this use of a shell builtin is not implemented yet'],
  disown: ['builtin', 'leave it out — a job started with & already outlives its line'],
  parameter: [
    'parameter-expansion',
    '${!NAME}, ${NAME@Q}, ${NAME~} and ${ command; } are not supported yet',
  ],
  special: ['special-parameter', '$- has no value here'],
  array: ['array', 'unsupported array form'],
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
  /** `line`: where it stands; where a dash stopped reading. */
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

const QUOTED = 'Unterminated quoted string';
const boundary = /[ \t\n;|&<>()]/u;
// For `lexeme`: each start of a match is one too.
const BARE_NAME = /^(?:[a-zA-Z_]\w*|[0-9@?#*!$-])$/u;
const NAME = /^(?:[a-zA-Z_]\w*|\d+|[@*#?$!-])$/u;
const OPERATOR = /^(?::?[-=?+]|##?|%%?|:|\/\/?|\^\^?|,,?|[@~])$/u;

/** What is read as one text: a here-document's body, `$((…))`, or the operand of `${x…}`. */
interface Inside {
  readonly kind: 'body' | 'arithmetic' | 'operand' | 'regex' | 'pattern';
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
    /** The file it is of: a refusal names it; else ''. */
    protected readonly path: string,
    protected depth: number,
    protected readonly dialect: Dialect,
    protected readonly background = true,
    /** The line of the whole text that `source` starts on. */
    private readonly first = 1,
    protected readonly bashProgram?: BashRead,
  ) {}

  /** The program of a `$(`, up to its `)` and past it. */
  protected abstract substitution(): Program;
  /** The program that is all of `source`, read as this one is. */
  protected abstract nestedProgram(source: string, at: number): Program;

  protected line(at: number): number {
    return this.first - 1 + this.source.slice(0, at).split('\n').length;
  }
  /** `dash`: its words for it; `at`: what bash says the line of. */
  protected unterminated(dash: string, closing: string, at: number): never {
    if (this.dialect === 'sh') this.syntax(dash);
    throw new UnfinishedInput(
      `shell: unexpected EOF while looking for matching \`${closing}'`,
      this.line(at),
    );
  }
  /** As dash says it. */
  protected syntax(why: string): never {
    throw new ScriptSyntaxError(`Syntax error: ${why}`, this.line(this.i));
  }
  protected gap(name: string, what: string, at: number): never {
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

  /** Where a subscript's blanks end no word: `a[1 + 2]=x` before the command's name, `[1 + 2]=x` in `(…)`. */
  protected place: 'command' | 'operand' | 'element' = 'command';

  protected word(inside?: Inside): Word {
    const at = this.i;
    const parts: Part[] = [];
    const outer = inside?.quoted ?? false;
    /** `"` is itself. */
    const plain =
      inside?.kind === 'body' || (inside?.kind === 'arithmetic' && this.dialect !== 'bash');
    const escapes = `\\\`$${plain ? '' : '"'}${inside?.kind === 'operand' ? '}' : ''}`;
    const sums = inside?.kind === 'arithmetic';
    const pattern = inside?.kind === 'regex' || inside?.kind === 'pattern';
    const indexed =
      this.place === 'command' ? /^[a-zA-Z_]\w*\[[^\]\n;]*\]\+?=/u : /^\[[^\]\n;]*\]\+?=/u;
    const indexEnd =
      !inside && this.place !== 'operand' && this.dialect === 'bash'
        ? indexed.exec(this.source.slice(at))?.[0].length
        : undefined;
    let bracket = false;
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
      if (!inner && pattern && /[<>]/u.test(this.char) && this.source[this.i + 1] === '(')
        this.gap('process', this.source.slice(this.i, this.i + 2), this.i);
      if (!inside)
        return !inner && boundary.test(this.char) && !(indexEnd && this.i < at + indexEnd);
      if (pattern && bracket && this.char === ')') return false;
      if (
        inside.kind === 'pattern' &&
        this.char === '(' &&
        /[?*+@!]/u.test(this.source[this.i - 1] ?? '')
      )
        return false;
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
        if (end < 0) this.unterminated(QUOTED, "'", start);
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
        const body = this.backticks(double && !plain);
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
        if (!this.bashProgram) this.gap('ansi-c', "$'", start);
        const decoded = ansiQuote(this.source, this.i, this.bashProgram.locale === 'utf8');
        if (!decoded) this.unterminated(QUOTED, "'", start);
        literal(decoded.text, true);
        this.i = decoded.end;
      } else if (c === '$' && !double && this.dialect === 'bash' && this.char === '"') {
        // A locale string: untranslated, it is the double-quoted text.
      } else if (c === '$') {
        const part = this.parameter(start, double);
        if (part) parts.push(part);
        else literal(c, double);
      } else {
        if (pattern && !inner) {
          if (c === '[') bracket = true;
          if (c === ']') bracket = false;
        }
        if (sums && !inner && inside.stops === ']') level += c === '[' ? 1 : c === ']' ? -1 : 0;
        if ((sums || (pattern && !bracket)) && !inner) level += c === '(' ? 1 : c === ')' ? -1 : 0;
        literal(c, double);
      }
    }
    if (inner) this.unterminated(QUOTED, '"', opening);
    if (hidden >= 0) this.unterminated(QUOTED, "'", hidden);
    return { at, raw: raw + this.source.slice(from, this.i), parts };
  }

  /** At the second `(` of `((`: the expression, past its `))`. bash: `undefined`, nothing read, when they are commands' own. */
  protected arithmetic(start: number): Word | undefined {
    const from = this.i++;
    const expression = this.word({ kind: 'arithmetic', quoted: true, stops: ')' });
    if (!this.char) this.unterminated("Missing '))'", ')', start);
    this.i++;
    // `((a)\⏎)` that starts a command is two subshells.
    if (this.source[start] === '$') this.continuations();
    if (this.char === ')') {
      this.i++;
      return this.checkedExpression(expression, start);
    }
    if (this.dialect === 'sh') this.syntax("Missing '))'");
    if (!this.char) this.unterminated("Missing '))'", ')', start);
    this.i = from;
    return undefined;
  }

  /** Check the variable names an arithmetic expression reads before any command runs. */
  protected checkedExpression(expression: Word, start: number): Word {
    if (this.bashProgram) {
      for (const part of expression.parts)
        if (part.kind === 'literal')
          for (const [name] of part.text.matchAll(/\b[a-zA-Z_]\w*/gu))
            this.special(name, name, start);
    }
    return expression;
  }

  private parameter(start: number, quoted: boolean): Part | undefined {
    if (this.char === '{') {
      this.i++;
      this.continuations();
      return this.braced(start, quoted);
    }
    const name = this.lexeme(BARE_NAME);
    if (!name) return;
    const bare = /^[a-zA-Z_]/u.test(name);
    this.special(name, `$${name}`, start);
    return { kind: 'parameter', name, quoted, bare };
  }

  /** Special parameters without a value here. */
  protected special(name: string, what: string, at: number): void {
    if (this.bashProgram) checkBashVariable(name, this.bashProgram);
    if (this.bashProgram && name === 'BASH_VERSINFO') this.gap('array', what, at);
    if (name === '-') this.gap('special', what, at);
  }

  /** `${` is read. */
  private braced(start: number, quoted: boolean): Part {
    const bash = this.dialect === 'bash';
    const rest = this.source.slice(this.i);
    if (bash && /^[ \t\n|]/u.test(rest)) this.lacks(start, 'parameter');
    if (bash && /^[#!]?[a-zA-Z_]\w*\[/u.test(rest)) {
      const keys = rest[0] === '!';
      const length = rest[0] === '#';
      if (keys || length) this.i++;
      const name = this.lexeme(NAME);
      this.special(name, name, start);
      if (PLACE.test(name) && !this.source.startsWith('[0]', this.i)) this.lacks(start, 'array');
      this.i++;
      const sub = this.checkedExpression(
        this.word({ kind: 'arithmetic', quoted: true, stops: ']' }),
        start,
      );
      if (!sub.raw || this.char !== ']') this.lacks(start, 'array');
      this.i++;
      const element = sub.raw === '@' || sub.raw === '*' ? sub.raw : sub;
      if (keys && typeof element !== 'string') this.lacks(start, 'parameter');
      const op = length ? { kind: 'length' as const } : this.operation(start, quoted);
      if (op === null || this.source[this.i] !== '}' || (op?.kind === 'default' && op.test === '='))
        this.lacks(start, 'array');
      this.close(start);
      return {
        kind: 'parameter',
        name: PLACE.test(name) ? `${name}[0]` : name,
        quoted,
        keys,
        element: PLACE.test(name) ? undefined : element,
        op,
      };
    }
    // `${#x}`; not `${#}`, `${#-x}`.
    const from = this.i;
    let name = '';
    if (this.char === '#') {
      this.i++;
      name = this.lexeme(NAME);
    }
    const length = name !== '' && this.char === '}';
    if (!length) {
      this.i = from;
      name = this.lexeme(NAME);
    }
    if (bash && name === '!' && /[\w@*#]/u.test(this.char)) this.lacks(start, 'parameter');
    if (bash && name && this.char === '[') this.lacks(start, 'array');
    const op = length ? ({ kind: 'length' } as const) : name ? this.operation(start, quoted) : null;
    if (op === null) {
      this.word({ kind: 'operand', quoted, stops: '}' });
      this.close(start);
      return { kind: 'bad', raw: this.source.slice(start, this.i), quoted };
    }
    this.close(start);
    this.special(name, this.source.slice(start, this.i), start);
    return { kind: 'parameter', name, quoted, ...(op ? { op } : {}) };
  }
  private close(start: number): void {
    if (this.char !== '}') this.unterminated("Missing '}'", '}', start);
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
        this.checkedExpression(this.word({ kind: 'arithmetic', quoted: true, stops }), start);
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

  private backticks(double: boolean): Program {
    const start = this.i - 1;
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
    this.unterminated('EOF in backquote substitution', '`', start);
  }
}
