/**
 * What a word becomes: parameters, `${…}`, `$((…))`, `~`, then field splitting and pathnames, as
 * dash for a sh file and a `sh -c` line, as bash for a typed line. Commands are the runner's.
 */
import type { FsSync } from '@riftydev/vfs';
import { ArithmeticError, EMPTY, evaluate } from './arithmetic.ts';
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
  matchingBracket,
} from './script-tree.ts';
import { type State, Unassignable } from './shell-state.ts';

/** What bash escapes in a pattern of `[[ … ]]`: `set -x` shows it so. */
const CONDITION_QUOTES = /[!#%()*\-.:=?[\]^|\\]/gu;
export const BASH_ASSIGNMENT = /^[a-zA-Z_]\w*\+?=/u;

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
  /** Text with expansions: a subscript given to a command (`unset 'a[$i]'`). */
  parse(text: string, from: Reading): Word;
  /** Writes the diagnostic; the line ends. */
  fail(message: string, status: number, from: Reading): never;
  /** Writes the diagnostic; the line goes on. `failed`: the word failed, which ends a `set -e` shell. */
  warn(message: string, from: Reading, failed?: boolean): void;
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

  /** The elements `a=(…)`, `a+=(…)`, `a[i]=x` or `a[i]+=x` writes; the others stay. */
  /** `trace`: `set -x`'s line of a one-element write, told before its subscript is read. */
  arrayValue(word: Word, from: Reading, trace?: (left: string, text: string) => Promise<void>) {
    return this.resolve(this.array(word, from, trace));
  }

  private *array(
    word: Word,
    from: Reading,
    trace?: (left: string, text: string) => Promise<void>,
  ): Reader<ReadonlyMap<bigint, string>> {
    const { state } = from;
    const name = /^\w+/u.exec(word.raw)![0];
    const append = word.raw.startsWith(`${name}+=`);
    // Only the writes are staged: expansions on the right still see the array as it was.
    const previous = !word.elements || append ? state.elements(name) : undefined;
    const values = new Map<bigint, string>();
    // `a=(…)` empties the array first: a negative index counts from what it holds so far.
    let top = !previous
      ? 0n
      : state.isArray(name)
        ? state.index(name, -1n) + 1n
        : BigInt(previous.size);
    const put = function* (this: Expansion, at: Word, lead: number): Reader<bigint> {
      const { sub, subscript, plus, value } = assigned(at, lead);
      // bash names `a[i]`, or in `(…)` the whole `[i]=x`.
      const written = lead ? `${at.raw.slice(0, lead)}[${sub}]` : at.raw;
      // bash expands the value first.
      const text = this.join(yield* this.pieces(value, from), state, true).slice(1);
      if (lead && trace) yield trace(`${written}${plus ? '+' : ''}`, text).then(() => '');
      if (!sub.trim()) this.host.fail(`${written}: bad array subscript`, 1, from);
      if (!lead && /^\s*[@*]\s*$/u.test(sub))
        this.host.fail(`${written}: cannot assign to non-numeric index`, 1, from);
      // `a[i]=`'s subscript is read as `$((…))` is; `[i]=` in `(…)` loses its quotes first.
      const read = lead ? this.host.parse(`$((${sub}))`, from) : subscript;
      const sum = this.join(yield* this.pieces(read, from), state);
      let n: bigint;
      try {
        n = lead ? BigInt(sum) : this.integer(sum, from);
      } catch (error) {
        if (!(error instanceof ArithmeticError)) throw error;
        return this.host.fail(error.message, 1, from);
      }
      const i = n < 0n ? top + n : n;
      if (i < 0n) this.host.fail(`${written}: bad array subscript`, 1, from);
      values.set(i, (plus ? (values.get(i) ?? previous?.get(i) ?? '') : '') + text);
      if (i >= top) top = i + 1n;
      return i + 1n;
    };
    if (!word.elements) {
      yield* put.call(this, word, name.length);
      return values;
    }
    let next = top;
    for (const entry of word.elements) {
      if (/^\[.*?\]\+?=/su.test(entry.raw)) next = yield* put.call(this, entry, 0);
      // bash expands braces in an element, not in `[i]=x`.
      else
        for (const each of expandBraces(entry))
          for (const value of this.fields(yield* this.pieces(each, from), state)) {
            // bash wraps past the last index, then refuses it.
            if (next > MAX_INDEX) this.host.fail(`${name}[${-next}]: bad array subscript`, 1, from);
            values.set(next++, value);
            if (next > top) top = next;
          }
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

  /** The fields of a `for`'s words. */
  async words(words: readonly Word[], from: Reading): Promise<string[]> {
    const fields: string[] = [];
    for (const word of this.bash ? words.flatMap(expandBraces) : words)
      for (const field of await this.split(word, from)) fields.push(field);
    return fields;
  }

  /** `subject` against a `case` pattern. */
  async matches(subject: string, pattern: Word, from: Reading): Promise<boolean> {
    const pieces = await this.read(pattern, from);
    return matches(subject, this.pattern(pieces, from.state), { dash: !this.bash });
  }

  /** An operand of `[[ … ]]`, as text and as a pattern with its quoted parts literal. */
  async operandOf(word: Word, from: Reading): Promise<Field> {
    const assigns = BASH_ASSIGNMENT.test(word.raw);
    const pieces = await this.read(word, from);
    const fields = this.expand(pieces, from.state, false, assigns, CONDITION_QUOTES);
    const all = (part: keyof Field) => fields.map((field) => field[part]).join('');
    return { value: all('value'), pattern: all('pattern') };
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

  /** An expression given as text: an operand of `[[ … -eq … ]]`. */
  integer(text: string, from: Reading): bigint {
    const { state } = from;
    const bad = (name: string, index: bigint | undefined): boolean =>
      index !== undefined && index !== EMPTY && state.index(name, index) < 0n;
    return evaluate(text, this.bash, {
      get: (name, index) => {
        if (index !== undefined) state.checkArray(name);
        // `a[]`: no element; under `set -u` no name either.
        if (index === EMPTY) return state.nounset ? this.unset('(null)', from) : undefined;
        if (index !== undefined && state.nounset && !state.has(name)) this.unset(name, from);
        // bash: an index before the first element is told, and counts as 0.
        if (bad(name, index))
          return void this.host.warn(`${name}: bad array subscript`, from, true);
        const value = index === undefined ? this.value(name, from) : state.get(name, index);
        this.lacks(name, value, state);
        // Under `set -u` dash reads an unset name as 0 too, bash an element an array lacks.
        const lacking = this.bash && state.nounset && !state.has(name);
        return value ?? (lacking ? this.unset(name, from) : undefined);
      },
      set: (name, value, given, written) => {
        if (given !== undefined) state.checkArray(name);
        // No array: bash writes past a scalar's one element, `a[-1]` is it.
        const scalar = given !== undefined && given < 0n && !state.isArray(name);
        const index = scalar ? given + BigInt(state.has(name)) : given;
        if (bad(name, index))
          return this.host.warn(`${name}[${written ?? index}]: bad array subscript`, from, true);
        // bash ends a `set -e` shell on a readonly name, in a condition too.
        if (this.bash && state.errexit) this.assign(name, value, from, index);
        else state.assign(name, value, index);
      },
      warn: (message, failed) => this.host.warn(message, from, failed),
      named: (name) => {
        state.checkArray(name);
        if (this.bash && state.nounset && !state.has(name)) this.unset(name, from);
      },
    });
  }

  /** A subscript a command was given as text, read as `$((…))` is: `unset 'a[$i]'`. */
  async subscript(text: string, from: Reading): Promise<bigint> {
    return BigInt(await this.text(this.host.parse(`$((${text}))`, from), from));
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
    let counted = false;
    let whole = false;
    /** What a diagnostic names: `a[@]`. */
    let shown = name;
    if (element) {
      if (this.bash) state.checkArray(name);
      const array = state.elements(name);
      // bash: a scalar's `${a[@]:1}` is its substring.
      whole = typeof element === 'string' && !state.isArray(name) && op?.kind === 'substring';
      if (whole) {
        value = this.value(name, from);
        // Unset, it is no word: `"${a[@]:1}"`.
        if (value === undefined) return [{ quoted, list: [], star: element === '*' }];
      } else if (typeof element === 'string') {
        // bash: `${#a[@]}` of no variable is unbound under `set -u`, `${a[@]}` is none.
        // A scalar's too: bash has it as no array.
        const lacks = state.nounset && !state.isArray(name);
        if (lacks && op?.kind === 'length') this.host.fail(`${name}: unbound variable`, 1, from);
        if (op?.kind === 'length') return [{ quoted, text: String(array.size) }];
        indices = [...array.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        list = indices.map((i) => (keys ? String(i) : array.get(i)!));
        shown = `${name}[${element}]`;
        name = element;
      } else {
        // bash: an element's length of no array is 0 unread, unbound under `set -u`.
        if (op?.kind === 'length' && !state.isArray(name) && (state.nounset || !state.has(name))) {
          if (state.nounset) this.unset(`${name}[${element.raw}]`, from);
          return [{ quoted, text: '0' }];
        }
        const index = state.index(name, yield* this.number(element, from));
        // bash tells an index before the first element and reads none; its length fails.
        if (index < 0n && op?.kind === 'length')
          this.host.fail(`[${element.raw}]: bad array subscript`, 1, from);
        if (index < 0n) this.host.warn(`${name}: bad array subscript`, from, true);
        // `${#a[9]}` of an array is 0 under `set -u` too.
        counted = op?.kind === 'length' && state.has(name);
        name = `${name}[${element.raw}]`;
        value = array.get(index);
      }
    } else value = none ? '' : list ? undefined : this.value(name, from);
    const joint = (ifs: boolean): string =>
      ifs ? (state.vars.get('IFS') ?? ' ').slice(0, 1) : ' ';
    // `${COLUMNS:-80}` has its answer.
    const asks = op?.kind === 'default' && /^(?:COLUMNS|LINES)$/u.test(name);
    if (from.sum && !list && !asks) this.lacks(name, value, state);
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
      return [{ quoted, text: yield* this.assignOrFail(list ? shown : name, op, from) }];
    }
    // bash: `${#BASH_SOURCE[0]}` of its array is a count; `FUNCNAME` outside a function and
    // `LINENO`, no array, are unbound under `set -u`.
    if (op?.kind === 'length' && name === 'BASH_SOURCE[0]') counted = true;
    if (op?.kind === 'length' && name === 'LINENO[0]' && state.nounset && this.bash)
      this.unset(name, from);
    if (!list && value === undefined && state.nounset && !counted)
      this.unset(name, from, op === undefined);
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
      // A scalar's `"${a[@]:9}"` past its end is no word, as an array's.
      if (whole && element === '@' && cut.length === 0 && beyond(cut))
        return [{ quoted, list: [], star: false }];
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

  private assign(name: string, value: string, from: Reading, index?: bigint): void {
    try {
      from.state.assign(name, value, index);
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
    /** An array's: the offset is an index, not a place. */
    indices?: readonly bigint[],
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
    if (start < 0 || start > all.length) return Object.assign([], { beyond: true });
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
  private lacks(name: string, value: string | undefined, state: State): void {
    if (!this.bash || PLACE.test(name)) return;
    const gone = name === 'BASH_LINENO' ? state.returns === 0 : state.gone(name);
    refuseKept(name, value, this.host.bashProgram, gone);
  }

  /** `undefined`: unset. */
  value(name: string, from: Pick<Reading, 'state' | 'at'>): string | undefined {
    const { state } = from;
    const [, place] = (this.bash && PLACE.exec(name)) || [];
    // After `unset LINENO` it is a name like any.
    if (place && state.gone(place)) return state.get(place);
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
  private expand(
    pieces: readonly Piece[],
    state: State,
    split: boolean,
    assigns = false,
    /** The characters of a quoted text that its pattern escapes. */
    quotes = /[^/]/gsu,
  ): Field[] {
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
    /** The pattern ends in a quoted `+` or `@`, bare: it opens no group. */
    let inert = false;
    const quoted = (text: string): void => {
      value += text;
      pattern += text.replace(quotes, '\\$&');
      if (text) inert = quotes === CONDITION_QUOTES && /[+@]$/u.test(text);
    };
    const plain = (text: string): void => {
      if (inert && text.startsWith('(')) pattern = pattern.replace(/.$/u, '\\$&');
      if (text) inert = false;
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
/** `a[sub]+=value` from `lead`, the `[`: the subscript as written and its parts, and the value's. */
function assigned(word: Word, lead: number) {
  const close = matchingBracket(word.raw, lead + 1);
  const plus = word.raw[close + 1] === '+';
  const from = close + (plus ? 3 : 2);
  const before: Part[] = [];
  const parts: Part[] = [];
  let done = false;
  for (const part of word.parts) {
    if (done) parts.push(part);
    else if (part.kind === 'literal' && !part.quoted && /\]\+?=/u.test(part.text)) {
      const at = part.text.search(/\]\+?=/u);
      before.push({ ...part, text: part.text.slice(0, at) });
      // From its `=`: a `~` after it is an assignment's.
      parts.push({ ...part, text: part.text.slice(part.text.indexOf('=', at)) });
      done = true;
    } else before.push(part);
  }
  // The subscript's parts: past the `[`.
  const first = before[0];
  if (first?.kind === 'literal') before[0] = { ...first, text: first.text.slice(lead + 1) };
  const value = { at: word.at + from, raw: word.raw.slice(from), parts };
  const subscript = { at: word.at + lead + 1, raw: word.raw.slice(lead + 1, close), parts: before };
  return { sub: word.raw.slice(lead + 1, close), subscript, plus, value };
}

const MAX_INDEX = 2n ** 63n - 1n;
/** The offset was outside what is sliced. */
const beyond = (cut: readonly string[]): boolean => (cut as { beyond?: boolean }).beyond === true;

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
