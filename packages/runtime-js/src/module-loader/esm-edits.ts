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
  /**
   * 1-based output line -> 1-based source line: after a source newline, the next source line;
   * else its first source character's (its own newline included); else `0` (generated text only).
   */
  readonly lineMap: readonly number[];
  /** Where the body's columns leave the source's: `[line, column, moved right by]…`, in order. */
  readonly columnShifts: readonly number[];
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
    else out.replace(edit.text, edit.end);
    open = { edit, outer: open };
  }
  while (open !== undefined) closeTop();
  out.source(source.length);
  return {
    body: out.body,
    lineMap: asArray(out.lineMap),
    columnShifts: asArray(out.columnShifts),
  };
}

/** The rendered body and its line map, source copied up to an offset or generated text appended. */
class Output {
  body = '';
  readonly lineMap = list<number>();
  readonly columnShifts = list<number>();
  private sourceLine = 1;
  private cursor = 0;
  /** Offsets where the current line starts, in the body and in the source. */
  private bodyLineStart = 0;
  private sourceLineStart = 0;
  private shift = 0;

  constructor(private readonly text: string) {
    this.lineMap[0] = 0;
  }

  /** Copies the source from the cursor up to `to`. */
  source(to: number): void {
    if (to <= this.cursor) return;
    this.advance(to, true);
  }

  generated(text: string): void {
    this.body += text;
    const base = this.body.length - text.length;
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
      this.lineMap[this.lineMap.length] = 0;
      this.bodyLineStart = base + i + 1;
    }
  }

  /** `text`, whose last character is at the source's `start` when that is on this line. */
  value(text: string, start: number): void {
    const known = start >= this.sourceLineStart;
    if (known) this.shiftTo(this.cursor, 0);
    this.generated(text);
    if (known) this.shiftTo(start, 1);
  }

  /** The body's character `back` from its end stands for the source's at `offset`. */
  private shiftTo(offset: number, back: number): void {
    const column = this.body.length - back - this.bodyLineStart;
    this.shift = column - (offset - this.sourceLineStart);
    this.shifted(column);
  }

  private shifted(column: number): void {
    const { columnShifts: to } = this;
    to[to.length] = this.lineMap.length;
    to[to.length] = column + 1;
    to[to.length] = this.shift;
  }

  /** `text` in place of the source up to `to`. */
  replace(text: string, to: number): void {
    this.generated(text);
    this.advance(to, false);
  }

  /** Replaced newlines advance the source line without starting an output line. */
  private advance(to: number, copied: boolean): void {
    const span = this.text.slice(this.cursor, to);
    if (copied) {
      const last = this.lineMap.length - 1;
      if (!this.lineMap[last]) this.lineMap[last] = this.sourceLine;
      const column = this.body.length - this.bodyLineStart;
      const shift = column - (this.cursor - this.sourceLineStart);
      if (shift !== this.shift) {
        this.shift = shift;
        this.shifted(column);
      }
      this.body += span;
    }
    for (let i = span.indexOf('\n'); i !== -1; i = span.indexOf('\n', i + 1)) {
      this.sourceLine++;
      this.sourceLineStart = this.cursor + i + 1;
      if (!copied) continue;
      this.lineMap[this.lineMap.length] = this.sourceLine;
      this.bodyLineStart = this.body.length - span.length + i + 1;
      this.shift = 0;
    }
    this.cursor = to;
  }
}
