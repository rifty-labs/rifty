/**
 * The ES module transform's edits and their rendering over the source. Producers (declaration
 * plan, import references, top-level-await sites) each hand a list; `applyEdits` takes them in
 * rank order. Ranges are `[start, end)` over the source, never empty.
 * - A replacement: the range becomes `text`; nothing may lie inside it.
 * - A wrap: `open` before the range, `close` after it, the range kept; edits inside it stay inside.
 * Order is containment: an outer wrap opens first and closes last; a wrap closing where another
 * opens closes first. At an equal range a wrap holds a replacement, and of two wraps the
 * earlier-ranked producer's is outer (within one producer: the earlier emitted). Anything else —
 * a partial overlap, an edit inside a replacement, an empty or out-of-source range — throws.
 */

import { primordials } from '@riftydev/io';

export type EsmEdit = EsmReplacement | EsmWrap;

export interface EsmReplacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /**
   * The range starts with a name whose value `text` reads at this offset. V8's place for that read is
   * the name's start.
   */
  readonly read?: number;
  /** The range ends in the parenthesis of the name's call, `text` in this one: placed at the name too. */
  readonly call?: number;
}

export interface EsmWrap {
  readonly start: number;
  readonly end: number;
  readonly open: string;
  readonly close: string;
  /** `close` ends in a member read, which stands for the range: its name's column is `start`. */
  readonly value?: true;
}

export interface AppliedEdits {
  readonly body: string;
  /** Where the body's columns leave the source's: `[line, column, moved right by]…`, in order. */
  readonly columnShifts: readonly number[];
  readonly undo: Undo;
}

/** `[at, length, source]…`, in order: what stands in the body at `at`, and what stood there. */
export type Undo = readonly (number | string)[];

/** The source of the body that `text` has from `start` to `end`. */
export function original(text: string, undo: Undo, start = 0, end = text.length): string {
  let source = '';
  let from = start;
  for (let i = 0; i < undo.length; i += 3) {
    const at = start + (undo[i] as number);
    source += (apply(slice, text, [from, at]) as string) + (undo[i + 2] as string);
    from = at + (undo[i + 1] as number);
  }
  return source + (apply(slice, text, [from, end]) as string);
}

interface Ranked {
  readonly edit: EsmEdit;
  readonly rank: number;
  readonly seq: number;
}

interface Open {
  readonly edit: EsmEdit;
  readonly outer: Open | undefined;
}

const sort = primordials.ArrayPrototypeSort as (
  ranked: Ranked[],
  compare: (a: Ranked, b: Ranked) => number,
) => void;
const { hasOwn: objectHasOwn, setPrototypeOf } = Object;
const arrayPrototype = Array.prototype;
/**
 * A list built as `a[a.length] = x`: a program's replaced `push`, or its accessor on an index of
 * `Array.prototype`, has no part in it.
 */
const list = <T>(): T[] => setPrototypeOf([], null);
const asArray = <T>(built: T[]): T[] => setPrototypeOf(built, arrayPrototype);
const isWrap = (edit: EsmEdit): edit is EsmWrap => objectHasOwn(edit, 'open');

function describe(edit: EsmEdit): string {
  return `[${edit.start}, ${edit.end}) ${JSON.stringify(isWrap(edit) ? [edit.open, edit.close] : edit.text)}`;
}

/** `producers`: edit lists, outermost rank first. */
export function applyEdits(
  source: string,
  producers: readonly (readonly EsmEdit[])[],
): AppliedEdits {
  const ranked = list<Ranked>();
  for (let rank = 0; rank < producers.length; rank++) {
    const edits = producers[rank] as readonly EsmEdit[];
    for (let i = 0; i < edits.length; i++) {
      const edit = edits[i] as EsmEdit;
      if (!(edit.start >= 0 && edit.start < edit.end && edit.end <= source.length))
        throw new Error(`internal: ESM edit ${describe(edit)} has an empty or out-of-source range`);
      ranked[ranked.length] = { edit, rank, seq: ranked.length };
    }
  }
  sort(
    ranked,
    (a, b) =>
      a.edit.start - b.edit.start ||
      b.edit.end - a.edit.end ||
      Number(isWrap(b.edit)) - Number(isWrap(a.edit)) ||
      a.rank - b.rank ||
      a.seq - b.seq,
  );

  const out = new Output(source);
  let open: Open | undefined;
  const closeTop = (): void => {
    const { edit: top, outer } = open as Open;
    open = outer;
    if (isWrap(top)) {
      out.source(top.end);
      if (top.value) out.value(top.close, top.start);
      else out.generated(top.close);
    }
  };
  for (let i = 0; i < ranked.length; i++) {
    const { edit } = ranked[i] as Ranked;
    while (open !== undefined && open.edit.end <= edit.start) closeTop();
    const parent: EsmEdit | undefined = open?.edit;
    if (parent && (edit.end > parent.end || !isWrap(parent)))
      throw new Error(`internal: ESM edit ${describe(edit)} overlaps ${describe(parent)}`);
    out.source(edit.start);
    if (isWrap(edit)) out.generated(edit.open);
    else out.replace(edit);
    open = { edit, outer: open };
  }
  while (open !== undefined) closeTop();
  out.source(source.length);
  return {
    body: out.body,
    columnShifts: asArray(out.columnShifts),
    undo: out.undo,
  };
}

const { apply } = Reflect;
const { min } = Math;
const { POSITIVE_INFINITY } = Number;
const { stringify } = JSON;
const { replaceAll, slice } = String.prototype;
/** A line end JSON leaves in a string would end a line of the body. */
export function stringLiteral(value: string): string {
  const text = apply(replaceAll, stringify(value), ['\u2028', '\\u2028']) as string;
  return apply(replaceAll, text, ['\u2029', '\\u2029']) as string;
}

const LINE_END = /[\n\r\u2028\u2029]/;
const { RegExpPrototypeExec: exec } = primordials;
const indexOf = primordials.StringPrototypeIndexOf as (
  text: string,
  search: string,
  from: number,
) => number;

/** The next place of one terminator, searched for again only once passed. */
class Terminator {
  private at = -1;
  constructor(private readonly character: string) {}

  /** The first one from `from` on (never less than before), or `Infinity`. */
  from(text: string, from: number): number {
    if (this.at < from) {
      const at = indexOf(text, this.character, from);
      this.at = at === -1 ? POSITIVE_INFINITY : at;
    }
    return this.at;
  }
}

/**
 * The rendered body: source copied up to an offset, or generated text appended. Every source line
 * keeps its number: a replaced range leaves its line ends, generated text holds none.
 */
class Output {
  body = '';
  /** `body` ends in a CR. Kept, not read off it: an index would flatten the growing string. */
  private afterCR = false;
  readonly columnShifts = list<number>();
  readonly undo = list<number | string>();
  private cursor = 0;
  /** The current line, 1-based, the same in the body and in the source, and where each starts it. */
  private line = 1;
  private bodyLineStart = 0;
  private sourceLineStart = 0;
  private shift = 0;
  /**
   * The source's next line end, `[endStart, endStop)`, `Infinity` past the last: found once, a
   * bundle's line can be long and its edits many.
   */
  private endStart = 0;
  private endStop = 0;
  private readonly lf = new Terminator('\n');
  private readonly cr = new Terminator('\r');
  private readonly ls = new Terminator('\u2028');
  private readonly ps = new Terminator('\u2029');

  constructor(private readonly text: string) {
    this.findLineEnd();
  }

  /** From `endStop` on. */
  private findLineEnd(): void {
    const { text, endStop: from } = this;
    const lf = this.lf.from(text, from);
    const cr = this.cr.from(text, from);
    this.endStart = min(lf, cr, this.ls.from(text, from), this.ps.from(text, from));
    this.endStop = this.endStart + (cr === this.endStart && lf === cr + 1 ? 2 : 1);
  }

  /** Copies the source from the cursor up to `to`. */
  source(to: number): void {
    if (to <= this.cursor) return;
    if (this.columnShift(this.cursor, 0) !== this.shift) this.shiftTo(this.cursor, 0);
    this.separate(this.text[this.cursor]);
    const base = this.body.length - this.cursor;
    this.body += this.text.slice(this.cursor, to);
    this.afterCR = this.text[to - 1] === '\r';
    this.advance(to, () => base + this.endStop);
  }

  /** A CR and an LF the source had apart stay two line ends. */
  private separate(next: string | undefined): void {
    if (next === '\n' && this.afterCR) this.put(' ', '');
  }

  /** Text of the transform's own. */
  generated(text: string): void {
    if (exec(LINE_END, text) !== null)
      throw new Error(`internal: ESM edit ${JSON.stringify(text)} moves lines`);
    this.put(text, '');
    if (text !== '') this.afterCR = false;
  }

  /** `text` where the source has `source`. */
  private put(text: string, source: string): void {
    const { undo } = this;
    if (text !== '' || source !== '') {
      undo[undo.length] = this.body.length;
      undo[undo.length] = text.length;
      undo[undo.length] = source;
    }
    this.body += text;
  }

  /** `text`, whose last character is at the source's `start` when that is on this line. */
  value(text: string, start: number): void {
    const known = start >= this.sourceLineStart;
    if (known) this.shiftTo(this.cursor, 0);
    this.generated(text);
    if (known) this.shiftTo(start, 1);
  }

  /** `text` in place of the range. */
  replace({ start, end: to, text, read, call }: EsmReplacement): void {
    this.put('', this.text.slice(start, to));
    this.generated(text.slice(0, read));
    if (read !== undefined) {
      this.shiftTo(start, 0);
      this.generated(text.slice(read, call));
    }
    if (call !== undefined) {
      this.shiftTo(start, 0);
      this.generated(text.slice(call));
    }
    this.advance(to, () => {
      const end = apply(slice, this.text, [this.endStart, this.endStop]) as string;
      this.separate(end);
      this.put(end, '');
      this.afterCR = end === '\r';
      return this.body.length;
    });
  }

  /** The body's character `back` from its end stands for the source's at `offset`. */
  private shiftTo(offset: number, back: number): void {
    this.shift = this.columnShift(offset, back);
    const { columnShifts: to } = this;
    to[to.length] = this.line;
    to[to.length] = this.body.length - back - this.bodyLineStart + 1;
    to[to.length] = this.shift;
  }

  private columnShift(offset: number, back: number): number {
    return this.body.length - back - this.bodyLineStart - (offset - this.sourceLineStart);
  }

  /** The cursor to `to`; `bodyLine`: where the body's line after a passed line end starts. */
  private advance(to: number, bodyLine: () => number): void {
    while (this.endStart < to) {
      this.line++;
      this.sourceLineStart = this.endStop;
      this.bodyLineStart = bodyLine();
      this.shift = 0;
      this.findLineEnd();
    }
    this.cursor = to;
  }
}
