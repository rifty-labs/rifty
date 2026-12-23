/**
 * One parser for sh files, `sh -c` lines and typed lines (ADR-0618). Parses the entire input,
 * substitutions and heredoc bodies included, without consulting shell state: what rifty lacks is
 * refused by name before anything runs.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { missingOption } from './builtin-options.ts';
import {
  DASH_SH_BUILTINS,
  LINE_BUILTIN_NAMES,
  MISSING_BUILTIN_NAMES,
  isMissingBuiltin,
} from './command-names.ts';

/** `file`: a sh file (dash, narrower tables); `sh`: a `sh -c` line (dash); `bash`: a typed line. */
export type Dialect = 'file' | 'sh' | 'bash';

export type Part = { quoted: boolean } & (
  | { kind: 'literal'; text: string }
  /** `bare`: `$NAME`, which a name character after it would lengthen. */
  | { kind: 'parameter'; name: string; bare?: boolean }
  | { kind: 'substitution'; body: Program }
);
export interface Word {
  at: number;
  raw: string;
  parts: Part[];
}
export interface Redirect {
  fd: number;
  op: '>' | '>>' | '>|' | '>&' | '<' | '<&' | '<<' | '<<<';
  /** The file or fd; for `<<` the body. */
  target: Word;
}
interface Arm {
  patterns: Word[];
  body: Program;
}
interface Branch {
  condition: Program;
  body: Program;
}
export type Command = { redirects: Redirect[] } & (
  | { kind: 'simple'; assignments: Word[]; words: Word[] }
  | { kind: 'if'; branches: Branch[]; otherwise: Program }
  /** Without `words`: over `"$@"`. */
  | { kind: 'for'; name: string; words?: Word[]; body: Program }
  | ({ kind: 'while' | 'until' } & Branch)
  | { kind: 'case'; subject: Word; arms: Arm[] }
  | { kind: 'subshell' | 'group'; body: Program }
  /** `text`: the list as written, for the job notices. */
  | { kind: 'background'; body: Program; text: string }
);
type Join = ';' | '&&' | '||';
export type Program = { join: Join; stages: Command[]; negate?: boolean }[];
type Token = Word | { at: number; raw: string; fd?: number };

interface Heredoc {
  readonly at: number;
  readonly redirect: Redirect;
  readonly delimiter: string;
  readonly literal: boolean;
  readonly strip: boolean;
}

const names = (list: string): Set<string> => new Set(list.split(' '));
const POSIX_OPERATORS = '&& || ;; << <<- >> >& <& <> >| ; & | < > ( )';
const BASH_OPERATORS = `${POSIX_OPERATORS} <<< &> &>> |& ;& ;;& <( >(`;
/** Closed: a token is the longest entry; every prefix of an entry is one. */
export const OPERATORS: Readonly<Record<Dialect, ReadonlySet<string>>> = {
  file: names(POSIX_OPERATORS).add('\n'),
  sh: names(POSIX_OPERATORS).add('\n'),
  bash: names(BASH_OPERATORS).add('\n'),
};
const endings = names('in then elif else fi do done esac }');
const unsupported = names('for while until { !');
/** A line's reserved words this shell refuses; a sh file runs `case`. */
const COMPOUND: Readonly<Record<'sh' | 'bash', ReadonlySet<string>>> = {
  sh: names('case time'),
  bash: names('case select function time coproc [['),
};
/** Reserved as a literal first word of a typed command. */
export const RESERVED_WORDS: ReadonlySet<string> = new Set([
  ...endings,
  ...COMPOUND.bash,
  ...names('if for while until { ! ]]'),
]);
// dash rejects special builtins as function names, including its own local.
const specialBuiltins = new Set(
  'break continue eval exec exit export local readonly return set shift times trap unset'.split(
    ' ',
  ),
);
const builtins = new Set([':', 'test', '[', 'command', 'export', 'exec', 'exit']);
const boundary = /[ \t\n;|&<>()]/u;
const parameter = /^(?:[a-zA-Z_]\w*|[0-9@?#*!$-])/u;

/** A line's refusals: the feature named, and what to do meanwhile. */
const LINE_GAPS: Readonly<Record<string, readonly [feature: string, hint: string]>> = {
  compound: [
    'compound-command',
    'case/select, functions, [[ … ]] and time are not supported yet — use if, for, while and [ … ], or a node script',
  ],
  builtin: [
    'builtin',
    'this shell builtin (source, eval, exec, trap, shift, wait, …) is not implemented yet — use a node script',
  ],
  option: ['builtin-option', 'this use of a shell builtin is not implemented yet'],
  arithmetic: ['arithmetic', 'arithmetic is not supported yet — compute it with node -p'],
  disown: ['builtin', 'leave it out — a job started with & already outlives its line'],
  parameter: ['parameter-expansion', 'only $NAME and ${NAME} are supported'],
  special: ['special-parameter', '$$, $! and $- have no value here'],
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

export class ScriptSyntaxError extends SyntaxError {}
/** The input ends inside a construct: more text can complete it. */
class UnfinishedInput extends ScriptSyntaxError {}

export function parseScript(source: string, path = 'sh'): Program {
  return new Parser(source, path, 0).parse();
}

export interface LineOptions {
  readonly dialect: 'sh' | 'bash';
  /** False refuses `&` before anything runs. */
  readonly background?: boolean;
}

/** A typed or `sh -c` line; `warnings` are printed before it runs. */
export function parseLine(
  source: string,
  options: LineOptions,
): { readonly program: Program; readonly warnings: readonly string[] } {
  const parser = new Parser(source, '', 0, options.dialect, options.background);
  return { program: parser.parse(), warnings: parser.warnings };
}

/** What a typed line is so far: `commands` are the offsets of its command names. */
export function scanLine(source: string): {
  readonly unfinished: boolean;
  readonly commands: ReadonlySet<number>;
  readonly error?: unknown;
} {
  const parser = new Parser(source, '', 0, 'bash');
  const { commands } = parser;
  try {
    parser.parse();
    return { unfinished: parser.unfinished, commands };
  } catch (error) {
    if (parser.unfinished || error instanceof UnfinishedInput)
      return { unfinished: true, commands };
    return { unfinished: false, commands, error };
  }
}

/** A word's text when no part needs expansion; `undefined` otherwise. */
export function literalText(word: Word): string | undefined {
  let text = '';
  for (const part of word.parts) {
    if (part.kind !== 'literal') return;
    text += part.text;
  }
  return text;
}

const word = (raw: string): Word => ({
  at: 0,
  raw,
  parts: [{ kind: 'literal', text: raw, quoted: false }],
});
const errToOut = (): Redirect => ({ fd: 2, op: '>&', target: word('1') });

class Parser {
  /** Offsets of command names (words that are no assignment, redirect or argument). */
  readonly commands = new Set<number>();
  readonly warnings: string[] = [];
  /** Complete to run, but the input ends on a `\\` or inside a heredoc body. */
  unfinished = false;
  private i = 0;
  /** Open `$(`s. */
  private substituting = 0;
  private pending?: Token;
  /** The next token is the target of `>&` / `<&`: its digits are no fd (`2>&1>f`). */
  private duplicating = false;
  /** Heredocs whose bodies start at the next newline. */
  private heredocs: Heredoc[] = [];
  constructor(
    private readonly source: string,
    private readonly path: string,
    private depth: number,
    private readonly dialect: Dialect = 'file',
    private readonly background = true,
  ) {}

  private line(at: number): number {
    return this.source.slice(0, at).split('\n').length;
  }
  private location(at: number): string {
    return `${this.path}:${this.line(at)}`;
  }
  private syntax(why: string, at: number): never {
    throw new ScriptSyntaxError(`shell.script.syntax: ${this.location(at)}: ${why}`);
  }
  /** The next token cannot stand here: `why` in a file, bash's words in a line. */
  private unexpected(why: string, t = this.peek()): never {
    if (this.dialect === 'file') this.syntax(why, t.at);
    if (t.raw === '' && this.substituting) this.unterminated(why, ')', t.at);
    if (t.raw === '') throw new UnfinishedInput('shell: syntax error: unexpected end of file');
    const token = t.raw === '\n' ? 'newline' : t.raw;
    throw new ScriptSyntaxError(`shell: syntax error near unexpected token \`${token}'`);
  }
  private unterminated(why: string, closing: string, at: number): never {
    if (this.dialect === 'file') this.syntax(why, at);
    throw new UnfinishedInput(`shell: unexpected EOF while looking for matching \`${closing}'`);
  }
  private gap(name: string, what: string, at: number): never {
    if (this.dialect === 'file')
      throw new NotImplementedError(`shell.script.${name}`, `${this.location(at)}: ${what}`);
    const [feature, hint] = LINE_GAPS[name]!;
    throw new NotImplementedError(`shell.${feature}`, `\`${what}\`: ${hint}`);
  }
  private get char(): string {
    return this.source[this.i] ?? '';
  }

  private continuations(): void {
    while (this.source.startsWith('\\\n', this.i)) this.i += 2;
  }

  private lex(): Token {
    while (this.char) {
      if (this.char === ' ' || this.char === '\t') this.i++;
      else if (this.source.startsWith('\\\n', this.i)) this.continuations();
      else if (this.char === '#') {
        const end = this.source.indexOf('\n', this.i);
        this.i = end < 0 ? this.source.length : end;
      } else break;
    }
    const at = this.i;
    if (!this.char) return { at, raw: '' };
    // dash only consumes a single digit as an fd. 01>out retains the word 01.
    let fd: number | undefined;
    const target = this.duplicating;
    this.duplicating = false;
    if (/[0-9]/u.test(this.char) && !target) {
      let digits = '';
      do {
        digits += this.char;
        this.i++;
        this.continuations();
      } while (this.dialect === 'bash' && /[0-9]/u.test(this.char));
      if (this.char !== '<' && this.char !== '>') {
        this.i = at;
        return this.word();
      }
      fd = Number(digits);
    }
    const operators = OPERATORS[this.dialect];
    if (operators.has(this.char)) {
      let raw = this.char;
      this.i++;
      if (raw === '\n') {
        this.readHeredocs();
        return { at, raw };
      }
      this.continuations();
      while (this.char && operators.has(raw + this.char)) {
        raw += this.char;
        this.i++;
        this.continuations();
      }
      if (raw === '<(' || raw === '>(') this.gap('process', raw, at);
      return { at, raw, fd };
    }
    return this.word();
  }

  /** The bodies the line above asked for: each to its delimiter's line, or the input's end. */
  private readHeredocs(): void {
    const line = (strip: boolean): string => {
      const end = this.source.indexOf('\n', this.i);
      const text = this.source.slice(this.i, end < 0 ? undefined : end);
      this.i = end < 0 ? this.source.length : end + 1;
      return strip ? text.replace(/^\t+/u, '') : text;
    };
    // Expansions are read once every body is there: Enter in one asks for its rest first.
    const bodies = this.heredocs.splice(0).map(({ at, redirect, delimiter, literal, strip }) => {
      let body = '';
      let closed = false;
      while (this.i < this.source.length) {
        const from = this.i;
        let text = line(strip);
        // bash: `$(cat <<EOF … EOF)`, the delimiter's line goes on after the substitution.
        if (this.substituting && this.dialect === 'bash' && text.startsWith(`${delimiter})`)) {
          this.i = this.source.indexOf(delimiter, from) + delimiter.length;
          break;
        }
        // A continuation joins lines, tabs kept, before the delimiter is looked for.
        while (!literal && /(?<!\\)(?:\\\\)*\\$/u.test(text) && this.i < this.source.length)
          text = text.slice(0, -1) + line(false);
        closed = text === delimiter;
        if (closed) break;
        body += this.dialect === 'bash' || this.source[this.i - 1] === '\n' ? `${text}\n` : text;
      }
      if (!closed) {
        this.unfinished ||= !this.char;
        if (this.dialect === 'bash')
          this.warnings.push(
            `warning: here-document at line ${this.line(at)} delimited by end-of-file (wanted \`${delimiter}')`,
          );
      }
      return { redirect, literal, body };
    });
    for (const { redirect, literal, body } of bodies)
      redirect.target = literal
        ? { at: 0, raw: body, parts: [{ kind: 'literal', text: body, quoted: true }] }
        : this.expansions(body);
  }

  /** A whole here-document body: more input cannot end what it leaves open. */
  private expansions(body: string): Word {
    try {
      return this.nested(body, 0).word(true);
    } catch (error) {
      throw error instanceof UnfinishedInput ? new ScriptSyntaxError(error.message) : error;
    }
  }

  private nested(source: string, at: number): Parser {
    const path = this.dialect === 'file' ? this.location(at) : '';
    return new Parser(source, path, this.depth, this.dialect, this.background);
  }

  /** `heredoc`: the whole input is one double-quoted text in which `"` is itself. */
  private word(heredoc = false): Word {
    const at = this.i;
    const parts: Part[] = [];
    let double = heredoc;
    let opening = at;
    let quotedStart = 0;
    let raw = '';
    let from = at;
    const literal = (text: string, quoted: boolean) => {
      const last = parts.at(-1);
      if (last?.kind === 'literal' && last.quoted === quoted) last.text += text;
      else parts.push({ kind: 'literal', text, quoted });
    };
    while (this.char && (double || !boundary.test(this.char))) {
      const start = this.i;
      const c = this.source[this.i++]!;
      if (c === '$') this.continuations();
      if (c === '"' && !heredoc) {
        double = !double;
        if (double) {
          opening = start;
          quotedStart = parts.length;
        } else if (parts.length === quotedStart) literal('', true);
      } else if (!double && c === "'") {
        const end = this.source.indexOf("'", this.i);
        if (end < 0) this.unterminated('unterminated single quote', "'", start);
        literal(this.source.slice(this.i, end), true);
        this.i = end + 1;
      } else if (c === '\\') {
        const next = this.char;
        if (next === '\n') {
          raw += this.source.slice(from, start);
          from = ++this.i;
        } else if (!next || (double && !(heredoc ? '\\`$' : '\\`"$').includes(next))) {
          if (!next && !heredoc) this.unfinished = true;
          literal(c, double || !next);
        } else {
          literal(next, true);
          this.i++;
        }
      } else if (c === '`') {
        const body = this.backticks(start, double && !heredoc);
        parts.push({ kind: 'substitution', quoted: double, body });
      } else if (c === '$' && this.char === '(') {
        this.i++;
        this.continuations();
        if (this.source[this.i] === '(') this.gap('arithmetic', '$((', start);
        this.substituting++;
        // The bodies asked for before it start after it, at the next newline outside.
        const outer = this.heredocs.splice(0);
        const body = this.list([')'], true);
        this.need(')');
        this.heredocs.unshift(...outer);
        this.substituting--;
        parts.push({ kind: 'substitution', quoted: double, body });
      } else if (c === '$' && !double && this.dialect === 'bash' && this.char === "'") {
        this.gap('ansi-c', "$'", start);
      } else if (c === '$' && !double && this.dialect === 'bash' && this.char === '"') {
        // A locale string: untranslated, it is the double-quoted text.
      } else if (c === '$') {
        const bare = /[a-zA-Z_]/u.test(this.char);
        const name = this.parameterName(start);
        if (name === undefined) literal(c, double);
        else parts.push({ kind: 'parameter', name, quoted: double, bare });
      } else literal(c, double);
    }
    if (double && !heredoc) this.unterminated('unterminated double quote', '"', opening);
    return { at, raw: raw + this.source.slice(from, this.i), parts };
  }

  private parameterName(start: number): string | undefined {
    let name: string;
    if (this.char === '{') {
      const end = this.source.indexOf('}', ++this.i);
      if (end < 0) this.unterminated('missing }', '}', start);
      name = this.source.slice(this.i, end).replaceAll('\\\n', '');
      this.i = end + 1;
      if (!/^(?:[a-zA-Z_]\w*|0|[1-9]\d{0,8}|[@?#*])$/u.test(name) || this.lacks(name))
        this.parameterGap(name, this.source.slice(start, this.i), start);
    } else {
      const token = parameter.exec(this.source.slice(this.i))?.[0];
      if (!token) return;
      name = token;
      this.i += token.length;
      if (/^[a-zA-Z_]/u.test(name)) {
        while (this.source.startsWith('\\\n', this.i)) {
          this.continuations();
          const rest = /^\w+/u.exec(this.source.slice(this.i))?.[0];
          if (!rest) break;
          name += rest;
          this.i += rest.length;
        }
      }
      if (this.lacks(name)) this.parameterGap(name, `$${name}`, start);
    }
    return name;
  }
  /** A special parameter without a value here; a sh file's `$*` too. */
  private lacks(name: string): boolean {
    return /^[!$-]$/u.test(name) || (name === '*' && this.dialect === 'file');
  }
  private parameterGap(name: string, what: string, at: number): never {
    const special = this.dialect !== 'file' && /^[!$-]$/u.test(name);
    return this.gap(special ? 'special' : 'parameter', what, at);
  }

  private backticks(start: number, double: boolean): Program {
    let body = '';
    while (this.char) {
      const c = this.source[this.i++]!;
      if (c === '`') return this.nested(body, start).parse();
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

  private peek(): Token {
    this.pending ??= this.lex();
    return this.pending;
  }
  private take(): Token {
    const t = this.peek();
    this.pending = undefined;
    return t;
  }
  private eat(raw: string): boolean {
    if (this.peek().raw !== raw) return false;
    this.take();
    return true;
  }
  private need(raw: string): void {
    if (!this.eat(raw)) this.unexpected(`expected ${raw}`);
  }
  private readWord(): Word {
    const t = this.peek();
    if (!('parts' in t)) this.unexpected('expected word');
    this.take();
    return t;
  }
  private lines(): void {
    while (this.eat('\n')) {}
  }
  parse(): Program {
    const body = this.list([''], true);
    this.need('');
    this.readHeredocs();
    return body;
  }

  private list(stops: string[], empty = false): Program {
    if (++this.depth > 128) this.gap('nesting', 'more than 128 nested lists', this.i);
    const body: Program = [];
    let join: Join = ';';
    this.lines();
    // The and-or list `&` takes: where it starts, in the body and the source.
    let first = 0;
    let from = this.peek().at;
    while (!stops.includes(this.peek().raw)) {
      const { stages, negate } = this.pipeline();
      body.push({ join, stages, ...(negate ? { negate } : {}) });
      const t = this.peek();
      if (t.raw === '&&' || t.raw === '||') {
        join = t.raw;
        this.take();
        this.lines();
        if (stops.includes(this.peek().raw)) this.unexpected(`expected command after ${join}`);
        continue;
      }
      if (t.raw === '&') {
        if (this.dialect === 'file' || !this.background) this.gap('background', '&', t.at);
        this.take();
        const job = body.splice(first);
        const text = this.source.slice(from, t.at).trim();
        body.push({ join: ';', stages: [{ kind: 'background', body: job, text, redirects: [] }] });
        this.lines();
      } else if (this.eat(';') || this.eat('\n')) {
        this.lines();
      } else {
        // dash accepts a reserved terminator after a compound command. A trailing
        // redirect requires a separator in if lists, but not before esac.
        const needsSeparator =
          endings.has(t.raw) && t.raw !== 'esac' && stages.at(-1)!.redirects.length;
        if (stops.includes(t.raw) && !needsSeparator) break;
        this.unexpected('expected command separator');
      }
      join = ';';
      first = body.length;
      from = this.peek().at;
    }
    if (!empty && !body.length) this.unexpected('expected command');
    this.depth--;
    return body;
  }

  private pipeline(): { stages: Command[]; negate: boolean } {
    let negate = false;
    while (this.dialect !== 'file' && this.eat('!')) {
      if (negate && this.dialect === 'sh') this.unexpected('unexpected !', { at: 0, raw: '!' });
      negate = !negate;
    }
    // bash: `!` alone is a negated empty command.
    if (negate && this.dialect === 'bash' && ['', '\n', ';', '&&', '||'].includes(this.peek().raw))
      return { stages: [{ kind: 'simple', assignments: [], words: [], redirects: [] }], negate };
    const stages = [this.command()];
    for (;;) {
      if (this.eat('|&')) stages.at(-1)!.redirects.push(errToOut());
      else if (!this.eat('|')) return { stages, negate };
      this.lines();
      if (this.peek().raw === '!') this.unexpected('unexpected !');
      stages.push(this.command());
    }
  }

  private command(): Command {
    const t = this.peek();
    const redirects: Redirect[] = [];
    if (this.dialect !== 'file' && COMPOUND[this.dialect].has(t.raw))
      this.gap('compound', t.raw, t.at);
    if (this.eat('if')) {
      const branches: Branch[] = [];
      do {
        const condition = this.list(['then']);
        this.need('then');
        branches.push({ condition, body: this.list(['elif', 'else', 'fi']) });
      } while (this.eat('elif'));
      const otherwise = this.eat('else') ? this.list(['fi']) : [];
      this.need('fi');
      return { kind: 'if', branches, otherwise, redirects: this.redirects() };
    }
    if (this.dialect !== 'file' && this.eat('for')) return this.forLoop();
    if (this.dialect !== 'file' && (t.raw === 'while' || t.raw === 'until')) {
      this.take();
      const condition = this.list(['do']);
      return { kind: t.raw, condition, body: this.loopBody(), redirects: this.redirects() };
    }
    if (this.eat('case')) {
      const subject = this.readWord();
      this.lines();
      this.need('in');
      this.lines();
      const arms: Arm[] = [];
      while (!this.eat('esac')) {
        this.eat('(');
        const patterns = [this.readWord()];
        while (this.eat('|')) patterns.push(this.readWord());
        this.need(')');
        arms.push({ patterns, body: this.list([';;', 'esac'], true) });
        if (!this.eat(';;')) {
          this.need('esac');
          break;
        }
        this.lines();
      }
      return { kind: 'case', subject, arms, redirects: this.redirects() };
    }
    if (this.eat('(')) {
      if (this.dialect === 'bash' && this.char === '(') this.gap('arithmetic', '((', t.at);
      const body = this.list([')']);
      this.need(')');
      return { kind: 'subshell', body, redirects: this.redirects() };
    }
    if (this.dialect !== 'file' && this.eat('{')) {
      const body = this.list(['}']);
      this.need('}');
      return { kind: 'group', body, redirects: this.redirects() };
    }
    if (endings.has(t.raw) || (this.dialect === 'bash' && t.raw === ']]'))
      this.unexpected(`unexpected ${t.raw}`);
    if (this.dialect === 'file' && unsupported.has(t.raw)) {
      this.take();
      if (this.eat('(') && this.eat(')')) this.syntax('invalid function name', t.at);
      this.gap(t.raw === '{' ? 'group' : t.raw === '!' ? 'negation' : t.raw, t.raw, t.at);
    }
    const bash = this.dialect === 'bash';
    const assignments: Word[] = [];
    const words: Word[] = [];
    for (;;) {
      const token = this.peek();
      if ('parts' in token) {
        this.take();
        if (bash) this.bashWord(token, !words.length);
        if (!words.length && (bash ? /^[a-zA-Z_]\w*\+?=/u : /^[a-zA-Z_]\w*=/u).test(token.raw))
          assignments.push(token);
        else {
          if (!words.length) this.commands.add(token.at);
          words.push(token);
        }
      } else if (!this.redirect(redirects)) break;
    }
    if (!words.length && !assignments.length && !redirects.length)
      this.unexpected('expected command');
    const first = words[0];
    if (first) {
      if (this.dialect !== 'file' && this.peek().raw === '(') {
        if (words.length !== 1 || assignments.length || redirects.length) this.unexpected('');
        this.take();
        this.need(')');
        this.gap('compound', `${first.raw}()`, first.at);
      }
      if (this.eat('(')) {
        if (
          words.length !== 1 ||
          assignments.length ||
          redirects.length ||
          specialBuiltins.has(first.raw) ||
          !/^[a-zA-Z_]\w*$/u.test(first.raw)
        )
          this.syntax('invalid function name', first.at);
        this.need(')');
        this.lines();
        const body = this.peek();
        if (
          body.raw === '!' ||
          endings.has(body.raw) ||
          (!('parts' in body) && body.raw !== '(' && !/^[<>]/u.test(body.raw))
        )
          this.unexpected('expected function body');
        this.gap('function', first.raw, first.at);
      }
      this.checkBuiltin(words);
    }
    return { kind: 'simple', words, assignments, redirects };
  }

  private forLoop(): Command {
    if (this.dialect === 'bash' && this.peek().raw === '(' && this.char === '(')
      this.gap('arithmetic', 'for ((', this.peek().at);
    const { raw: name } = this.readWord();
    if (!/^[a-zA-Z_]\w*$/u.test(name))
      throw new ScriptSyntaxError(
        this.dialect === 'bash'
          ? `shell: \`${name}': not a valid identifier`
          : 'shell: syntax error: Bad for loop variable',
      );
    let words: Word[] | undefined;
    this.lines();
    if (this.eat('in')) {
      words = [];
      while ('parts' in this.peek()) words.push(this.readWord());
      if (!this.eat(';') && !this.eat('\n')) this.unexpected('expected do');
    } else this.eat(';');
    this.lines();
    const body = this.loopBody();
    return { kind: 'for', name, ...(words ? { words } : {}), body, redirects: this.redirects() };
  }
  private loopBody(): Program {
    this.need('do');
    const body = this.list(['done']);
    this.need('done');
    return body;
  }

  /** Words bash reads as more than a word: an array, `{fd}>`. The word's end is the read position. */
  private bashWord({ raw, at }: Word, leads: boolean): void {
    if (
      leads &&
      (/^[a-zA-Z_]\w*\[.*\]\+?=/su.test(raw) ||
        (/^[a-zA-Z_]\w*\+?=$/u.test(raw) && this.char === '('))
    )
      this.gap('array', raw, at);
    if (/^\{[a-zA-Z_]\w*\}$/u.test(raw) && /[<>]/u.test(this.char)) this.gap('fd', raw, at);
  }

  private checkBuiltin(words: Word[]): void {
    if (this.dialect !== 'file') {
      // Quotes do not hide a builtin, nor does `command`.
      const texts = words.map(literalText);
      const bash = this.dialect === 'bash';
      for (let index = 0; ; index++) {
        const name = texts[index];
        const at = words[index]?.at ?? 0;
        if (name === undefined) return;
        if (isMissingBuiltin(name, bash)) this.gap(name === 'disown' ? name : 'builtin', name, at);
        const missing = missingOption(name, texts.slice(index + 1), bash);
        if (missing) this.gap('option', missing, at);
        if (name !== 'command' || texts[index + 1]?.startsWith('-v')) return;
        if (texts[index + 1] === '--') index++;
      }
    }
    const literal = (word: Word | undefined) =>
      word?.parts.map((p) => (p.kind === 'literal' ? p.text : '\0')).join('');
    let index = 0;
    while (literal(words[index]) === 'command') {
      index++;
      while (/^-p+$/u.test(literal(words[index]) ?? '')) index++;
      if (literal(words[index]) === '--') index++;
    }
    const name = literal(words[index]);
    // dash's own only: `source` is a program to it.
    if (
      name &&
      (MISSING_BUILTIN_NAMES.has(name) || LINE_BUILTIN_NAMES.has(name)) &&
      DASH_SH_BUILTINS.has(name) &&
      !builtins.has(name)
    )
      this.gap('builtin', name, words[index]!.at);
  }

  private redirects(): Redirect[] {
    const redirects: Redirect[] = [];
    while (this.redirect(redirects)) {}
    return redirects;
  }

  private redirect(out: Redirect[]): boolean {
    const t = this.peek();
    if ('parts' in t || !/^(?:[<>]|&>)/u.test(t.raw)) return false;
    const op = t.raw;
    this.take();
    this.duplicating = this.dialect === 'bash' && (op === '>&' || op === '<&');
    if (this.dialect !== 'file' && this.peek().raw === '')
      this.unexpected('expected word', { at: t.at, raw: '\n' });
    const target = this.readWord();
    if (this.dialect !== 'file') {
      this.lineRedirect(op, t.fd, target, out);
      return true;
    }
    if (op.startsWith('<<')) this.gap('heredoc', op, t.at);
    const fd = t.fd ?? (op === '<' ? 0 : 1);
    if (fd > 2 || (op !== '<' && op !== '>' && op !== '>>' && op !== '>&'))
      this.gap('fd', op, t.at);
    if (op === '>&' && !/^[012]$/u.test(target.raw)) this.gap('fd', op + target.raw, t.at);
    out.push({ op, fd, target });
    return true;
  }
  private lineRedirect(op: string, given: number | undefined, target: Word, out: Redirect[]): void {
    const fd = given ?? (op.startsWith('<') ? 0 : 1);
    if (op === '&>' || op === '&>>') {
      out.push({ fd: 1, op: op === '&>' ? '>' : '>>', target }, errToOut());
      return;
    }
    if (op === '<<' || op === '<<-') {
      const redirect: Redirect = { fd, op: '<<', target };
      out.push(redirect);
      const literal = /['"\\]/u.test(target.raw);
      const delimiter = literalText(target) ?? target.raw;
      this.heredocs.push({ at: target.at, redirect, delimiter, literal, strip: op === '<<-' });
      return;
    }
    if (op === '<>') this.gap('fd', op, target.at);
    const text = literalText(target);
    if ((op === '>&' || op === '<&') && text !== undefined) {
      if (/^\d+-$/u.test(text)) this.gap('fd', op + target.raw, target.at);
      if (this.dialect === 'sh' && !/^(?:\d|-)$/u.test(text))
        throw new ScriptSyntaxError('shell: syntax error: Bad fd number');
    }
    out.push({ fd, op: op as Redirect['op'], target });
  }
}
