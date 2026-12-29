/**
 * What a word becomes: parameters, `${…}`, `$((…))`, `~`, then field splitting and pathnames, as
 * dash for a sh file and a `sh -c` line, as bash for a typed line. Commands are the runner's.
 */
import type { FsSync } from '@riftydev/vfs';
import { ArithmeticError, evaluate } from './arithmetic.ts';
import { refuseKept } from './bash-variables.ts';
import { expandBraces } from './brace-expand.ts';
import type { Fds } from './fds.ts';
import { type Field, expandGlob } from './glob-expand.ts';
import { matches, replace, trim } from './pattern.ts';
import {
  type Dialect,
  PLACE,
  type ParameterOp,
  type Part,
  type Program,
  type Word,
} from './script-tree.ts';
import { type State, Unassignable } from './shell-state.ts';

/** Where a word stands. */
export interface Reading {
  readonly state: State;
  readonly fds: Fds;
  /** For the shell's own diagnostics: the offset of the command or word. */
  readonly at: number;
  /** Set by a substitution. */
  readonly track?: { status: number };
  /** In an expression. */
  readonly sum?: true;
}

export interface ExpansionHost {
  readonly dialect: Dialect;
  /** `$0`. */
  readonly name: string;
  readonly fs: FsSync;
  readonly bashProgram?: boolean;
  readonly bashFile?: boolean;
  /** bash's `$LINENO`, `$FUNCNAME`, `$BASH_SOURCE`, whatever was assigned to them. */
  place(name: string, from: Pick<Reading, 'state' | 'at'>): string | undefined;
  substitute(body: Program, from: Reading): Promise<string>;
  /** Text with expansions. */
  parse(text: string, from: Reading): Word;
  /** Writes the diagnostic; the line ends. */
  fail(message: string, status: number, from: Reading): never;
}

/** What one part of a word read. */
type Piece =
  /** `written`: the word's own text, never split; `~` is read by where it stands. */
  | {
      readonly quoted: boolean;
      readonly text: string;
      readonly written?: { readonly first: boolean; readonly last: boolean };
    }
  /** `$@`, `$*`. */
  | { readonly quoted: boolean; readonly list: readonly string[]; readonly star: boolean };

/** Reads parts, and waits where a substitution runs. */
type Reader<T> = Generator<Promise<string>, T, string>;

export class Expansion {
  private readonly bash: boolean;
  constructor(private readonly host: ExpansionHost) {
    this.bash = host.dialect === 'bash';
  }

  /**
   * What each part of a word reads, left to right. Without a substitution it is known at once: a
   * command starts in the turn its line was submitted.
   */
  read(word: Word, from: Reading): readonly Piece[] | Promise<readonly Piece[]> {
    return this.resolve(this.pieces(word, from));
  }

  private resolve<T>(reader: Reader<T>): T | Promise<T> {
    const first = reader.next();
    if (first.done) return first.value;
    return (async () => {
      let step: IteratorResult<Promise<string>, T> = first;
      while (!step.done) step = reader.next(await step.value);
      return step.value;
    })();
  }

  /** The fields of a `for`'s words. */
  async words(words: readonly Word[], from: Reading): Promise<string[]> {
    const fields: string[] = [];
    for (const word of this.bash ? words.flatMap(expandBraces) : words)
      for (const field of await this.split(word, from)) fields.push(field);
    return fields;
  }

  arguments(words: readonly Word[], from: Reading) {
    return this.resolve(this.args(words, from));
  }
  private *args(input: readonly Word[], from: Reading) {
    const { state } = from;
    const fields: string[] = [];
    // `export` takes its `name=value` operands as assignments: not split.
    let declaration = false;
    const words = this.bash ? input.flatMap(expandBraces) : input;
    let arrays: Map<number, ReadonlyMap<bigint, string>> | undefined;
    for (const word of words) {
      const assigns = (this.bash ? BASH_ASSIGNMENT : ASSIGNMENT).test(word.raw);
      const split = !(declaration && assigns);
      if (word.elements) {
        arrays ??= new Map();
        arrays.set(fields.length - 1, yield* this.array(word, from));
        fields.push(word.raw);
        continue;
      }
      const pieces = yield* this.pieces(word, from);
      // bash reads `~` in any `name=value` word as in an assignment.
      const tilde = this.bash && assigns;
      if (split) for (const field of this.fields(pieces, state, tilde)) fields.push(field);
      else fields.push(this.join(pieces, state, true));
      // bash decides on the word as written, dash on the first field but `command`.
      const leads = this.bash ? words[0]!.raw : fields.find((f) => !/^(command|--)$/u.test(f));
      declaration = leads === 'export' || leads === 'local' || (this.bash && leads === 'declare');
    }
    return { fields, arrays };
  }

  arrayValue(word: Word, from: Reading) {
    return this.resolve(this.array(word, from));
  }

  private *array(word: Word, from: Reading): Reader<ReadonlyMap<bigint, string>> {
    const { state } = from;
    const name = /^\w+/u.exec(word.raw)![0];
    const append = word.raw.startsWith(`${name}+=`);
    // Stage only the writes. Expansions on the right still see the previous array.
    const previous = !word.elements || append ? state.elements(name) : undefined;
    const values = new Map<bigint, string>();
    const put = (sub: string, plus: string, text: string) => {
      const i = state.index(name, this.integer(sub, from));
      if (i < 0n) this.host.fail(`${name}[${sub}]: bad array subscript`, 1, from);
      values.set(i, (plus ? (values.get(i) ?? previous?.get(i) ?? '') : '') + text);
      return i + 1n;
    };
    if (!word.elements) {
      const text = this.join(yield* this.pieces(word, from), state, true);
      const [, index, plus, given] = /^\w+\[(.*?)\](\+?)=(.*)$/su.exec(text)!;
      put(index!, plus!, given!);
      return values;
    }
    let next = append ? state.index(name, -1n) + 1n : 0n;
    for (const entry of word.elements.flatMap(expandBraces)) {
      const pieces = yield* this.pieces(entry, from);
      if (/^\[.*?\]\+?=/su.test(entry.raw)) {
        const [, index, plus, given] = /^\[(.*?)\](\+?)=(.*)$/su.exec(
          this.join(pieces, state, true),
        )!;
        next = put(index!, plus!, given!);
      } else for (const value of this.fields(pieces, state)) values.set(next++, value);
    }
    return values;
  }

  /** A word as one text: an assignment, a `case` subject, a here-document's body. */
  async text(word: Word, from: Reading): Promise<string> {
    return this.join(await this.read(word, from), from.state);
  }
  join(pieces: readonly Piece[], state: State, assigns = false): string {
    return this.expand(pieces, state, false, assigns)
      .map((field) => field.value)
      .join('');
  }

  /** A word's fields: split, then each a pathname pattern. */
  fields(pieces: readonly Piece[], state: State, assigns = false): string[] {
    const fields = this.expand(pieces, state, true, assigns);
    if (state.noglob) return fields.map((field) => field.value);
    return fields.flatMap((field) => expandGlob(field, state.cwd, this.host.fs, this.bash));
  }

  /** `fields` of a word yet to be read. */
  async split(word: Word, from: Reading): Promise<string[]> {
    return this.fields(await this.read(word, from), from.state);
  }

  async regex(word: Word, from: Reading): Promise<string> {
    const pieces = await this.read(word, from);
    return pieces
      .map((piece) => {
        const text = this.join([piece], from.state);
        return piece.quoted ? text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') : text;
      })
      .join('');
  }

  async conditionGlob(word: Word, from: Reading): Promise<string> {
    return this.pattern(await this.read(word, from), from.state);
  }

  /** `subject` against a `case` pattern. */
  async matches(subject: string, pattern: Word, from: Reading): Promise<boolean> {
    const pieces = await this.read(pattern, from);
    return matches(subject, this.pattern(pieces, from.state), { dash: !this.bash });
  }

  /** The value of an expression; what is wrong with it throws `ArithmeticError`. */
  async compute(
    expression: Word,
    from: Reading,
    trace: (text: string) => Promise<void>,
  ): Promise<bigint> {
    const pieces = await this.read(expression, { ...from, sum: true });
    if (from.state.xtrace) await trace(this.join(pieces, from.state));
    return this.evaluate(pieces, from);
  }

  private pattern(pieces: readonly Piece[], state: State): string {
    return this.expand(pieces, state, false)
      .map((field) => field.pattern)
      .join('');
  }

  private evaluate(pieces: readonly Piece[], from: Reading): bigint {
    return this.integer(this.join(pieces, from.state), from);
  }

  integer(text: string, from: Reading): bigint {
    return evaluate(text, this.bash, {
      get: (name, index) => {
        const value = index === undefined ? this.value(name, from) : from.state.get(name, index);
        this.lacks(name, value);
        // Under `set -u` dash reads an unset name as 0 too, bash an element an array lacks.
        const lacking = this.bash && from.state.nounset && !from.state.has(name);
        return value ?? (lacking ? this.unset(name, from) : undefined);
      },
      set: (name, value, index) => from.state.assign(name, value, index),
    });
  }

  /** A subscript a command was given as text: `unset 'a[$i]'`. */
  async subscript(name: string, text: string, from: Reading): Promise<bigint> {
    const sum = await this.text(this.host.parse(`$((${text}))`, from), from);
    if (!/^-?\d+$/u.test(sum))
      this.host.fail(`${text}: arithmetic syntax error in expression`, 1, from);
    return from.state.index(name, BigInt(sum));
  }

  private *number(expression: Word, from: Reading, of = ''): Reader<bigint> {
    const pieces = yield* this.pieces(expression, { ...from, sum: true });
    try {
      return this.evaluate(pieces, from);
    } catch (error) {
      if (error instanceof Unassignable) return this.host.fail(error.message, 1, from);
      if (!(error instanceof ArithmeticError)) throw error;
      return this.host.fail(of + error.message, this.bash ? 1 : 2, from);
    }
  }

  private *pieces(word: Word, from: Reading): Reader<Piece[]> {
    const pieces: Piece[] = [];
    for (const [index, part] of word.parts.entries()) {
      const { quoted } = part;
      if (part.kind === 'literal') {
        const written = { first: index === 0, last: index === word.parts.length - 1 };
        pieces.push({ quoted, text: part.text, written });
      } else if (part.kind === 'substitution')
        pieces.push({ quoted, text: yield this.host.substitute(part.body, from) });
      else if (part.kind === 'arithmetic')
        pieces.push({ quoted, text: String(yield* this.number(part.expression, from)) });
      else if (part.kind === 'bad')
        this.host.fail(
          this.bash ? `${part.raw}: bad substitution` : 'Bad substitution',
          this.bash ? 1 : 2,
          from,
        );
      else pieces.push(...(yield* this.parameter(part, from)));
    }
    return pieces;
  }

  private *parameter(
    { name, op, quoted, element, keys }: Extract<Part, { kind: 'parameter' }>,
    from: Reading,
  ): Reader<readonly Piece[]> {
    const { state } = from;
    const all = name === '@' || name === '*';
    // dash: `${@…}` without parameters is an empty text.
    const none = all && !this.bash && op !== undefined && state.params.length === 0;
    let list: readonly string[] | undefined = all && !none ? state.params : undefined;
    let indices: bigint[] | undefined;
    let value: string | undefined;
    if (element) {
      const array = state.elements(name);
      if (typeof element === 'string') {
        if (op?.kind === 'length') return [{ quoted, text: String(array.size) }];
        indices = [...array.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        list = indices.map((i) => (keys ? String(i) : array.get(i)!));
        name = element;
      } else {
        const index = state.index(name, yield* this.number(element, from));
        name = `${name}[${element.raw}]`;
        if (index < 0n) this.host.fail(`${name}: bad array subscript`, 1, from);
        value = array.get(index);
      }
    } else value = none ? '' : list ? undefined : this.value(name, from);
    const joint = (ifs: boolean): string =>
      ifs ? (state.vars.get('IFS') ?? ' ').slice(0, 1) : ' ';
    // `${COLUMNS:-80}` has its answer.
    const asks = op?.kind === 'default' && /^(?:COLUMNS|LINES)$/u.test(name);
    if (from.sum && !list && !asks) this.lacks(name, value);
    if (op?.kind === 'default') {
      const text = list ? list.join(joint(name === '*')) : value;
      const set = list ? list.length > 0 : value !== undefined;
      const has = set && !(op.empty && text === '');
      if (has !== (op.test === '+')) {
        // `"${@:+x}"`: no field without parameters, an empty one with an empty parameter.
        if (op.test === '+')
          return [
            list?.length === 0 ? { quoted, list: [], star: name === '*' } : { quoted, text: '' },
          ];
        return [list ? { quoted, list, star: name === '*' } : { quoted, text: value! }];
      }
      if (op.test === '-' || op.test === '+') return yield* this.operand(op.word, quoted, from);
      return [{ quoted, text: yield* this.assignOrFail(name, op, from) }];
    }
    if (!list && value === undefined && state.nounset) this.unset(name, from, op === undefined);
    if (op?.kind === 'length') {
      if (list && this.bash) return [{ quoted, text: String(list.length) }];
      const text = list ? list.join(joint(true)) : (value ?? '');
      // dash counts bytes.
      const length = this.bash ? [...text].length : new TextEncoder().encode(text).length;
      return [{ quoted, text: String(length) }];
    }
    // Nothing to edit: the operands are not read.
    const text = list && !quoted ? list.join(' ') : value;
    const trims = this.bash && op?.kind === 'trim' && text === '';
    if (op && (trims || (!list && text === undefined)))
      return [list ? { quoted, list, star: name === '*' } : { quoted, text: '' }];
    if (op?.kind === 'substring') {
      const items = list ? (indices ? list : [this.host.name, ...list]) : [...(value ?? '')];
      const cut = yield* this.slice(name, items, op, list !== undefined, from, indices);
      return [list ? { quoted, list: cut, star: name === '*' } : { quoted, text: cut.join('') }];
    }
    if (op && list?.length === 0) return [{ quoted, list, star: name === '*' }];
    const edit = op ? yield* this.edit(op, from) : (text: string) => text;
    if (list) return [{ quoted, list: op ? list.map(edit) : list, star: name === '*' }];
    return [{ quoted, text: edit(value ?? '') }];
  }

  /** `${x-word}`: the word in the place of the parameter, what is unquoted in it split. */
  private *operand(word: Word, quoted: boolean, from: Reading): Reader<readonly Piece[]> {
    const pieces: Piece[] = yield* this.pieces(word, from);
    // `"${x-}"` is an empty field.
    if (quoted) return [...pieces, { quoted, text: '' }];
    const home = from.state.vars.get('HOME');
    return pieces.flatMap((piece): Piece[] => {
      if (!('text' in piece) || piece.quoted || !piece.written) return [piece];
      const { text, written } = piece;
      const tilde =
        home !== undefined &&
        written.first &&
        (this.bash ? /^~(?:[/:]|$)/u : /^~(?:\/|$)/u).test(text);
      if (!tilde || (text === '~' && !written.last)) return [{ quoted: false, text }];
      return [
        { quoted: true, text: home },
        { quoted: false, text: text.slice(1) },
      ];
    });
  }

  private *assignOrFail(
    name: string,
    { test, empty, word }: Extract<ParameterOp, { kind: 'default' }>,
    from: Reading,
  ): Reader<string> {
    const fixed = test === '=' && !/^[a-zA-Z_]/u.test(name);
    if (fixed && this.bash) this.host.fail(`$${name}: cannot assign in this way`, 1, from);
    const pieces = yield* this.operand(word, false, from);
    if (fixed) this.host.fail(`${name}: bad variable name`, 2, from);
    const text = this.join(pieces, from.state);
    if (test === '=') {
      this.assign(name, text, from);
      return text;
    }
    const why = empty
      ? this.bash
        ? 'parameter null or not set'
        : 'parameter not set or null'
      : 'parameter not set';
    return this.host.fail(
      `${name}: ${word.parts.length > 0 ? text : why}`,
      this.unsetStatus(from.state),
      from,
    );
  }

  private assign(name: string, value: string, from: Reading): void {
    try {
      from.state.assign(name, value);
    } catch (error) {
      if (!(error instanceof Unassignable)) throw error;
      this.host.fail(error.message, 1, from);
    }
  }

  /** `${x:offset:length}`, over characters or, for `$@`, `$0` and the parameters. */
  private *slice(
    name: string,
    all: readonly string[],
    { offset, length }: Extract<ParameterOp, { kind: 'substring' }>,
    list: boolean,
    from: Reading,
    indices?: bigint[],
  ): Reader<readonly string[]> {
    const clamp = (n: bigint): number => Number(n > 2n ** 31n ? 2n ** 31n : n);
    const n = yield* this.number(offset, from, `${name}: `);
    const given = clamp(n);
    const sought = n < 0n ? (indices?.at(-1) ?? -1n) + 1n + n : n;
    const start = indices
      ? sought < 0n
        ? -1
        : indices.findIndex((i) => i >= sought)
      : given < 0
        ? all.length + given
        : given;
    if (start < 0 || start > all.length) return [];
    if (length === undefined) return all.slice(start);
    const count = clamp(yield* this.number(length, from, `${name}: `));
    const end = count < 0 ? all.length + count : start + count;
    if (count < 0 && (list || end < start))
      this.host.fail(`${length.raw}: substring expression < 0`, 1, from);
    return all.slice(start, end);
  }

  private *edit(
    op: Extract<ParameterOp, { kind: 'trim' | 'replace' | 'case' }>,
    from: Reading,
  ): Reader<(text: string) => string> {
    const { state } = from;
    const pattern = this.pattern(yield* this.pieces(op.pattern, from), state);
    const how = { dash: !this.bash };
    if (op.kind === 'trim') return (text) => trim(text, pattern, op.side, op.longest, how);
    if (op.kind === 'case') {
      const change = (char: string): string => {
        if (pattern !== '' && !matches(char, pattern, how)) return char;
        const other = op.upper ? char.toUpperCase() : char.toLowerCase();
        // `ß` has no one letter for it.
        return [...other].length === 1 ? other : char;
      };
      return (text) => [...text].map((c, i) => (i === 0 || op.all ? change(c) : c)).join('');
    }
    const by = op.by ? yield* this.operand(op.by, false, from) : [];
    // bash 5.2: an unquoted `&` is what matched.
    const replacement = (match: string): string =>
      by
        .map((piece) => {
          const text = 'text' in piece ? piece.text : piece.list.join(' ');
          return piece.quoted
            ? text
            : text.replace(/\\([&\\])|&/gu, (_, escaped?: string) => escaped ?? match);
        })
        .join('');
    if (op.all) return (text) => replace(text, pattern, '/', replacement);
    // An unquoted first `#` or `%`, written or a variable's: the match is at that end.
    const [, anchor, body] = /^([#%]?)(.*)$/su.exec(pattern)!;
    return (text) => replace(text, body!, anchor as '' | '#' | '%', replacement);
  }

  /** Asked for in an expression. */
  private lacks(name: string, value: string | undefined): void {
    if (this.bash && !PLACE.test(name)) refuseKept(name, value, this.host.bashProgram);
  }

  /** `undefined`: unset. */
  value(name: string, from: Pick<Reading, 'state' | 'at'>): string | undefined {
    const { state } = from;
    const [, place] = (this.bash && PLACE.exec(name)) || [];
    if (place) return this.host.place(place, from);
    if (name === '$') return String(state.owner.pid());
    if (name === '?') return String(state.status);
    if (name === '!') return state.jobs.last?.toString();
    if (name === '#') return String(state.params.length);
    if (/^0+$/u.test(name)) return this.host.name;
    if (/^\d+$/u.test(name)) return state.params[Number(name) - 1];
    return state.get(name);
  }

  /** `set -u`: the line ends; an interactive shell goes on. */
  private unset(name: string, from: Reading, plain = false): never {
    const positional = plain && this.bash && /^[\d!]/u.test(name) ? '$' : '';
    const why = this.bash ? 'unbound variable' : 'parameter not set';
    return this.host.fail(`${positional}${name}: ${why}`, this.unsetStatus(from.state), from);
  }
  private unsetStatus(state: State): number {
    return this.bash ? (this.host.bashFile || state.inner || state.errexit ? 1 : 127) : 2;
  }

  /** Quoted text stays whole, unquoted expansions split on `IFS`. */
  private expand(pieces: readonly Piece[], state: State, split: boolean, assigns = false): Field[] {
    const fields: Field[] = [];
    let value = '';
    let pattern = '';
    let kept = false;
    /** The field before ended at a blank: a separator after it is the same one. */
    let blank = false;
    const end = (): void => {
      if (value !== '' || kept) fields.push({ value, pattern });
      value = '';
      pattern = '';
      kept = false;
    };
    const quoted = (text: string): void => {
      value += text;
      pattern += text.replace(/[^/]/gsu, '\\$&');
    };
    const plain = (text: string): void => {
      value += text;
      pattern += text;
    };
    const unquoted = (text: string): void => {
      if (!split) {
        plain(text);
        return;
      }
      const ifs = state.vars.get('IFS') ?? ' \t\n';
      for (const char of text) {
        if (!ifs.includes(char)) {
          plain(char);
          continue;
        }
        const blanks = ' \t\n'.includes(char);
        if (value !== '' || kept) {
          end();
          blank = blanks;
        } else if (!blanks) {
          if (!blank) fields.push({ value: '', pattern: '' });
          blank = false;
        }
      }
    };
    const home = state.vars.get('HOME');
    for (const piece of pieces) {
      const { quoted: whole } = piece;
      if ('text' in piece && piece.written) {
        const { first, last } = piece.written;
        if (whole) quoted(piece.text);
        else if (home === undefined) plain(piece.text);
        // `~`'s text is quoted: no pattern in it.
        else
          for (const [i, text] of tildes(piece.text, first, last, assigns).entries()) {
            if (i > 0) quoted(home);
            plain(text);
          }
        kept ||= whole;
      } else if ('text' in piece) {
        if (whole) {
          quoted(piece.text);
          kept = true;
        } else unquoted(piece.text);
      } else if (whole && piece.star) {
        quoted(piece.list.join((state.vars.get('IFS') ?? ' ').slice(0, 1)));
        kept = true;
      } else {
        const [separator] = state.vars.get('IFS') ?? ' ';
        if (this.bash && split && !whole && separator) {
          // bash splits them as one text.
          unquoted(piece.list.join(separator));
          continue;
        }
        // One text: dash joins `$@` as `$*`.
        const joint = piece.star || !this.bash ? (separator ?? '') : ' ';
        for (const [i, param] of piece.list.entries()) {
          if (i > 0) {
            if (!split) plain(joint);
            else {
              if (whole) kept = true;
              end();
            }
          }
          if (whole) {
            quoted(param);
            kept = true;
          } else unquoted(param);
        }
      }
    }
    end();
    return fields;
  }
}

/**
 * An unquoted text cut at each `~` that is a home directory: at the word's start, in an assignment
 * after its first `=` and each `:`; alone or before a `/`.
 */
function tildes(text: string, first: boolean, last: boolean, assigns: boolean): string[] {
  const out: string[] = [];
  let from = 0;
  for (const { index: at } of text.matchAll(/~/gu)) {
    const before = text.slice(0, at);
    const after = text[at + 1];
    const starts = assigns
      ? (first && /^[^=]*=$/u.test(before)) || before.endsWith(':')
      : first && at === 0;
    if (!starts || !(after === undefined ? last : after === '/' || (assigns && after === ':')))
      continue;
    out.push(text.slice(from, at));
    from = at + 1;
  }
  return [...out, text.slice(from)];
}

const ASSIGNMENT = /^[a-zA-Z_]\w*=/u;
const BASH_ASSIGNMENT = /^[a-zA-Z_]\w*\+?=/u;
