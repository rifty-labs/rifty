/** Non-interactive sh. Parse the entire input, including substitutions, without consulting shell state. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { DASH_SH_BUILTINS, MISSING_BUILTIN_NAMES } from './command-names.ts';

export type Part = { quoted: boolean } & (
  | { kind: 'literal'; text: string }
  | { kind: 'parameter'; name: string }
  | { kind: 'substitution'; body: Program }
);
export interface Word {
  at: number;
  raw: string;
  parts: Part[];
}
export interface Redirect {
  fd: number;
  op: '>' | '>>' | '<' | '>&';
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
  | { kind: 'case'; subject: Word; arms: Arm[] }
  | { kind: 'subshell'; body: Program }
);
type Join = ';' | '&&' | '||';
export type Program = { join: Join; stages: Command[] }[];
type Token = Word | { at: number; raw: string; fd?: number };

const endings = new Set(['in', 'then', 'elif', 'else', 'fi', 'do', 'done', 'esac', '}']);
const unsupported = new Set(['for', 'while', 'until', '{', '!']);
// dash rejects special builtins as function names, including its own local.
const specialBuiltins = new Set(
  'break continue eval exec exit export local readonly return set shift times trap unset'.split(
    ' ',
  ),
);
const builtins = new Set(['test', '[', 'command', 'export', 'exec', 'exit']);
const boundary = /[ \t\n;|&<>()]/u;
const operator = /^(?:&&|\|\||;;|<<-?|>>|>&|<&|<>|>\||[;\n&|<>()])/u;
const parameter = /^(?:[a-zA-Z_]\w*|[0-9@?#*!$-])/u;

export class ScriptSyntaxError extends SyntaxError {}

export function parseScript(source: string, path = 'sh'): Program {
  return new Parser(source, path, 0).parse();
}

class Parser {
  private i = 0;
  private pending?: Token;
  constructor(
    private readonly source: string,
    private readonly path: string,
    private depth: number,
  ) {}

  private location(at: number): string {
    return `${this.path}:${this.source.slice(0, at).split('\n').length}`;
  }
  private syntax(why: string, at = this.peek().at): never {
    throw new ScriptSyntaxError(`shell.script.syntax: ${this.location(at)}: ${why}`);
  }
  private gap(name: string, what: string, at: number): never {
    throw new NotImplementedError(`shell.script.${name}`, `${this.location(at)}: ${what}`);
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
    if (/[0-9]/u.test(this.char)) {
      fd = Number(this.char);
      this.i++;
      this.continuations();
      if (this.char !== '<' && this.char !== '>') {
        this.i = at;
        return this.word();
      }
    }
    const op = operator.exec(this.source.slice(this.i))?.[0];
    if (op) {
      this.i += op.length;
      let raw = op;
      if (op.length === 1 && op !== '\n') {
        this.continuations();
        const pair = operator.exec(op + this.char)?.[0];
        if (pair?.length === 2) {
          raw = pair;
          this.i++;
        }
      }
      return { at, raw, fd };
    }
    return this.word();
  }

  private word(): Word {
    const at = this.i;
    const parts: Part[] = [];
    let double = false;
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
      if (c === '"') {
        double = !double;
        if (double) {
          opening = start;
          quotedStart = parts.length;
        } else if (parts.length === quotedStart) literal('', true);
      } else if (!double && c === "'") {
        const end = this.source.indexOf("'", this.i);
        if (end < 0) this.syntax('unterminated single quote', start);
        literal(this.source.slice(this.i, end), true);
        this.i = end + 1;
      } else if (c === '\\') {
        const next = this.char;
        if (next === '\n') {
          raw += this.source.slice(from, start);
          from = ++this.i;
        } else if (!next || (double && !'\\`"$'.includes(next))) literal(c, double);
        else {
          literal(next, true);
          this.i++;
        }
      } else if (c === '`') {
        parts.push({ kind: 'substitution', quoted: double, body: this.backticks(start, double) });
      } else if (c === '$' && this.char === '(') {
        this.i++;
        this.continuations();
        if (this.source[this.i] === '(') this.gap('arithmetic', '$((', start);
        const body = this.list([')'], true);
        this.need(')');
        parts.push({ kind: 'substitution', quoted: double, body });
      } else if (c === '$') {
        const name = this.parameterName(start);
        if (name === undefined) literal(c, double);
        else parts.push({ kind: 'parameter', name, quoted: double });
      } else literal(c, double);
    }
    if (double) this.syntax('unterminated double quote', opening);
    return { at, raw: raw + this.source.slice(from, this.i), parts };
  }

  private parameterName(start: number): string | undefined {
    let name: string;
    if (this.char === '{') {
      const end = this.source.indexOf('}', ++this.i);
      if (end < 0) this.syntax('missing }', start);
      name = this.source.slice(this.i, end).replaceAll('\\\n', '');
      this.i = end + 1;
      if (!/^(?:[a-zA-Z_]\w*|0|[1-9]\d{0,8}|[@?#])$/u.test(name))
        this.gap('parameter', this.source.slice(start, this.i), start);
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
      if (/^[*!$-]$/u.test(name)) this.gap('parameter', `$${name}`, start);
    }
    return name;
  }

  private backticks(start: number, double: boolean): Program {
    let body = '';
    while (this.char) {
      const c = this.source[this.i++]!;
      if (c === '`') return new Parser(body, this.location(start), this.depth).parse();
      if (
        c === '\\' &&
        (this.char === '\n' || '\\`$'.includes(this.char) || (double && this.char === '"'))
      ) {
        if (this.char !== '\n') body += this.char;
        this.i++;
      } else body += c;
    }
    this.syntax('unterminated backtick', start);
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
    if (!this.eat(raw)) this.syntax(`expected ${raw}`);
  }
  private readWord(): Word {
    const t = this.peek();
    if (!('parts' in t)) this.syntax('expected word');
    this.take();
    return t;
  }
  private lines(): void {
    while (this.eat('\n')) {}
  }
  parse(): Program {
    const body = this.list([''], true);
    this.need('');
    return body;
  }

  private list(stops: string[], empty = false): Program {
    if (++this.depth > 128) this.gap('nesting', 'more than 128 nested lists', this.i);
    const body: Program = [];
    let join: Join = ';';
    this.lines();
    while (!stops.includes(this.peek().raw)) {
      const stages = [this.command()];
      while (this.eat('|')) {
        this.lines();
        if (this.peek().raw === '!') this.syntax('unexpected !');
        stages.push(this.command());
      }
      body.push({ join, stages });
      const t = this.peek();
      if (t.raw === '&') this.gap('background', '&', t.at);
      if (t.raw === '&&' || t.raw === '||') {
        join = t.raw;
        this.take();
        this.lines();
        if (stops.includes(this.peek().raw)) this.syntax(`expected command after ${join}`);
      } else if (this.eat(';') || this.eat('\n')) {
        join = ';';
        this.lines();
      } else {
        // dash accepts a reserved terminator after a compound command. A trailing
        // redirect requires a separator in if lists, but not before esac.
        const needsSeparator =
          endings.has(t.raw) && t.raw !== 'esac' && stages.at(-1)!.redirects.length;
        if (stops.includes(t.raw) && !needsSeparator) break;
        this.syntax('expected command separator');
      }
    }
    if (!empty && !body.length) this.syntax('expected command');
    this.depth--;
    return body;
  }

  private command(): Command {
    const t = this.peek();
    const redirects: Redirect[] = [];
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
      const body = this.list([')']);
      this.need(')');
      return { kind: 'subshell', body, redirects: this.redirects() };
    }
    if (endings.has(t.raw)) this.syntax(`unexpected ${t.raw}`);
    if (unsupported.has(t.raw)) {
      this.take();
      if (this.eat('(') && this.eat(')')) this.syntax('invalid function name', t.at);
      this.gap(t.raw === '{' ? 'group' : t.raw === '!' ? 'negation' : t.raw, t.raw, t.at);
    }
    const assignments: Word[] = [];
    const words: Word[] = [];
    for (;;) {
      const token = this.peek();
      if ('parts' in token) {
        this.take();
        if (!words.length && /^[a-zA-Z_]\w*=/u.test(token.raw)) assignments.push(token);
        else words.push(token);
      } else if (!this.redirect(redirects)) break;
    }
    if (!words.length && !assignments.length && !redirects.length) this.syntax('expected command');
    const first = words[0];
    if (first) {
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
          this.syntax('expected function body');
        this.gap('function', first.raw, first.at);
      }
      this.checkBuiltin(words);
    }
    return { kind: 'simple', words, assignments, redirects };
  }

  private checkBuiltin(words: Word[]): void {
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
      MISSING_BUILTIN_NAMES.has(name) &&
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
    if ('parts' in t || !/^[<>]/u.test(t.raw)) return false;
    const op = t.raw;
    this.take();
    const target = this.readWord();
    if (op.startsWith('<<')) this.gap('heredoc', op, t.at);
    const fd = t.fd ?? (op === '<' ? 0 : 1);
    if (fd > 2 || (op !== '<' && op !== '>' && op !== '>>' && op !== '>&'))
      this.gap('fd', op, t.at);
    if (op === '>&' && !/^[012]$/u.test(target.raw)) this.gap('fd', op + target.raw, t.at);
    out.push({ op, fd, target });
    return true;
  }
}
