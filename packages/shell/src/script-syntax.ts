/**
 * One parser for sh files, `sh -c` lines and typed lines (ADR-0618). Parses the entire input,
 * substitutions and heredoc bodies included, without consulting shell state: what rifty lacks is
 * refused by name before anything runs.
 */
import { missingOption } from './builtin-options.ts';
import {
  DASH_SH_BUILTINS,
  LINE_BUILTIN_NAMES,
  MISSING_BUILTIN_NAMES,
  isMissingBuiltin,
} from './command-names.ts';
import {
  type Arm,
  type Branch,
  type Command,
  type Dialect,
  type Join,
  type Program,
  type Redirect,
  type Word,
  literalText,
} from './script-tree.ts';
import { ScriptSyntaxError, UnfinishedInput, WordSyntax } from './word-syntax.ts';

type Token = Word | { at: number; raw: string; fd?: number };

const names = (list: string): Set<string> => new Set(list.split(' '));
const POSIX_OPERATORS = '&& || ;; << <<- >> >& <& <> >| ; & | < > ( )';
const BASH_OPERATORS = `${POSIX_OPERATORS} <<< &> &>> |& ;& ;;& <( >(`;
/** Closed: a token is the longest entry; every prefix of an entry is one. */
export const OPERATORS: Readonly<Record<Dialect, ReadonlySet<string>>> = {
  file: names(POSIX_OPERATORS).add('\n'),
  sh: names(POSIX_OPERATORS).add('\n'),
  bash: names(BASH_OPERATORS).add('\n'),
};
/** Their operands are assignments too. */
const DECLARES = names('export local declare typeset readonly');
const endings = names('in then elif else fi do done esac }');
const unsupported = names('for while until { !');
/** A line's reserved words this shell refuses. */
const COMPOUND: Readonly<Record<'sh' | 'bash', ReadonlySet<string>>> = {
  sh: names('time'),
  bash: names('select time coproc [['),
};
/** Reserved as a literal first word of a typed command. */
export const RESERVED_WORDS: ReadonlySet<string> = new Set([
  ...endings,
  ...COMPOUND.bash,
  ...names('if case for while until function { ! ]]'),
]);
/** What a function's body starts with in bash; in dash any command does. */
const compounds = names('{ ( if case for while until select [[');
// dash rejects special builtins as function names, including its own local.
const specialBuiltins = new Set(
  'break continue eval exec exit export local readonly return set shift times trap unset'.split(
    ' ',
  ),
);
const builtins = new Set([':', 'test', '[', 'command', 'export', 'exec', 'exit']);

export function parseScript(source: string, path = 'sh'): Program {
  return new Parser(source, path, 0).parse();
}

export interface LineOptions {
  readonly dialect: 'sh' | 'bash';
  /** False refuses `&` before anything runs. */
  readonly background?: boolean;
  /** The file the text is of: a refusal names it. */
  readonly file?: string;
}

/** A typed or `sh -c` line; `warnings` are printed before it runs. */
export function parseLine(
  source: string,
  options: LineOptions,
): { readonly program: Program; readonly warnings: readonly string[] } {
  const { dialect, background, file = '' } = options;
  const parser = new Parser(source, file, 0, dialect, background);
  return { program: parser.parse(), warnings: parser.warnings };
}

/** `PS4`: text with expansions, read each time it is printed. */
export function parsePrompt(text: string, { dialect, background }: LineOptions): Word {
  return new Parser(text, '', 0, dialect, background).expansions(text);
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

const word = (raw: string): Word => ({
  at: 0,
  raw,
  parts: [{ kind: 'literal', text: raw, quoted: false }],
});
const errToOut = (): Redirect => ({ fd: 2, op: '>&', target: word('1') });

class Parser extends WordSyntax {
  /** Offsets of command names (words that are no assignment, redirect or argument). */
  readonly commands = new Set<number>();
  private pending?: Token;
  /** The next token is the target of `>&` / `<&`: its digits are no fd (`2>&1>f`). */
  private duplicating = false;

  /** The next token cannot stand here: `why` in a file, bash's words in a line. */
  private unexpected(why: string, t = this.peek()): never {
    if (this.dialect === 'file') this.syntax(why, t.at);
    if (t.raw === '' && this.substituting) this.unterminated(why, ')', t.at);
    const line = this.line(t.at);
    if (t.raw === '')
      throw new UnfinishedInput('shell: syntax error: unexpected end of file', line);
    const token = t.raw === '\n' ? 'newline' : t.raw;
    throw new ScriptSyntaxError(`shell: syntax error near unexpected token \`${token}'`, line);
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
      const start = this.i;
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
      return { redirect, literal, body, start };
    });
    for (const { redirect, literal, body, start } of bodies)
      redirect.target = literal
        ? { at: 0, raw: body, parts: [{ kind: 'literal', text: body, quoted: true }] }
        : this.expansions(body, start);
  }

  /** A whole here-document body: more input cannot end what it leaves open. */
  expansions(body: string, at = 0): Word {
    try {
      return this.nested(body, at).word({ kind: 'body', quoted: true, stops: '' });
    } catch (error) {
      throw error instanceof UnfinishedInput
        ? new ScriptSyntaxError(error.message, error.line)
        : error;
    }
  }

  protected nestedProgram(source: string, at: number): Program {
    return this.nested(source, at).parse();
  }
  protected substitution(): Program {
    this.substituting++;
    // The bodies asked for before it start after it, at the next newline outside.
    const outer = this.heredocs.splice(0);
    const body = this.list([')'], true);
    this.need(')');
    this.heredocs.unshift(...outer);
    this.substituting--;
    return body;
  }

  private nested(source: string, at: number): Parser {
    const { depth, dialect, background } = this;
    // A sh file's refusal names the line outside, then the one in here.
    return dialect === 'file'
      ? new Parser(source, this.location(at), depth, dialect, background)
      : new Parser(source, this.path, depth, dialect, background, this.line(at));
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
        // bash loses the `!` of a job that is one pipeline.
        if (this.dialect === 'bash' && job.length === 1) job[0] = { join, stages };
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
    if (this.dialect === 'bash' && this.eat('function')) {
      const name = this.readWord();
      if (this.peek().raw === '(' && /^[ \t]*\)/u.test(this.source.slice(this.i))) {
        this.take();
        this.need(')');
      }
      return this.definition(name);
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
        const body = this.list([';;', ';&', ';;&', 'esac'], true);
        const end = [';;', ';&', ';;&'].find((each) => this.eat(each)) as Arm['end'] | undefined;
        arms.push({ patterns, body, end: end ?? ';;' });
        if (!end) {
          this.need('esac');
          break;
        }
        this.lines();
      }
      return { kind: 'case', subject, arms, redirects: this.redirects() };
    }
    if (this.eat('(')) {
      const expression =
        this.dialect === 'bash' && this.char === '(' ? this.arithmetic(t.at) : undefined;
      if (expression) return { kind: 'arithmetic', expression, redirects: this.redirects() };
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
        if (bash) this.bashWord(token, !words.length || DECLARES.has(words[0]!.raw));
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
        const { raw } = first;
        if (this.dialect === 'sh' && (specialBuiltins.has(raw) || !/^[a-zA-Z_]\w*$/u.test(raw)))
          throw new ScriptSyntaxError(
            'shell: syntax error: Bad function name',
            this.line(first.at),
          );
        return this.definition(first);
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

  /** A function's body, after its name. */
  private definition(name: Word): Command {
    this.lines();
    if (this.dialect === 'bash' && !compounds.has(this.peek().raw)) this.unexpected('');
    if (++this.depth > 128) this.gap('nesting', 'more than 128 nested functions', name.at);
    const body = this.command();
    this.depth--;
    return { kind: 'function', name, body, redirects: [] };
  }

  private forLoop(): Command {
    if (this.dialect === 'bash' && this.peek().raw === '(' && this.char === '(')
      return this.countedLoop();
    const { raw: name, at } = this.readWord();
    if (!/^[a-zA-Z_]\w*$/u.test(name))
      throw new ScriptSyntaxError(
        this.dialect === 'bash'
          ? `shell: \`${name}': not a valid identifier`
          : 'shell: syntax error: Bad for loop variable',
        this.line(at),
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
    return {
      kind: 'for',
      at,
      name,
      ...(words ? { words } : {}),
      body,
      redirects: this.redirects(),
    };
  }
  /** bash's `for ((init; test; step))`. */
  private countedLoop(): Command {
    this.take();
    this.i++;
    const expression = (end: ';' | ')'): Word => {
      while (/[ \t\n]/u.test(this.char)) this.i++;
      const read = this.word({ kind: 'arithmetic', quoted: true, stops: ';)' });
      if (!this.char) this.unterminated('missing ))', ')', read.at);
      if (this.char !== end)
        throw new ScriptSyntaxError(
          `shell: syntax error: ${end === ';' ? 'arithmetic expression required' : "`;' unexpected"}`,
          this.line(this.i),
        );
      this.i++;
      return this.noElement(read, read.at);
    };
    const [init, test, step] = [expression(';'), expression(';'), expression(')')];
    if (this.char !== ')') this.unexpected('', { at: this.i, raw: '((' });
    this.i++;
    if (!this.eat(';')) this.eat('\n');
    this.lines();
    const body = this.loopBody();
    return { kind: 'count', init, test, step, body, redirects: this.redirects() };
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
        if (name !== 'command' || /^-p*v/u.test(texts[index + 1] ?? '')) return;
        while (/^-p+$/u.test(texts[index + 1] ?? '')) index++;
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
        throw new ScriptSyntaxError('shell: syntax error: Bad fd number', this.line(target.at));
    }
    out.push({ fd, op: op as Redirect['op'], target });
  }
}
