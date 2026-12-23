/**
 * Runs a `_posix-regex.ts` tree over one line: whether it matches, and the leftmost-longest match.
 * An automaton built as it is needed, so no pattern makes it backtrack. A lone surrogate stands
 * for a byte that is not UTF-8 (`_line-text.ts`): nothing in a pattern matches it.
 */

import { NotImplementedError } from '@riftydev/io';
import { encodeText } from './_line-text.ts';
import { type Assertion, type CharTest, type RegexNode, isWord } from './_posix-regex.ts';

type Step =
  | { readonly kind: 'char'; readonly test: CharTest }
  | { readonly kind: 'assert'; readonly what: Assertion }
  /** Goes on at each of `to`; the others go on at the next step. */
  | { readonly kind: 'fork'; to: number[] }
  | { readonly kind: 'match' };

/** What stands next to a position. */
type Side = 'edge' | 'word' | 'other';

/** Above it a pattern (`(a{1000}){1000}`) is refused: grep itself does not come back from it. */
const MAX_STEPS = 100_000;
/** The automaton starts over past this many states. */
const MAX_STATES = 4_000;

function compile(root: RegexNode): readonly Step[] {
  const steps: Step[] = [];
  const add = (step: Step): number => {
    if (steps.length >= MAX_STEPS) {
      throw new NotImplementedError('shell.grep.pattern-size', 'the pattern repeats too much');
    }
    return steps.push(step) - 1;
  };
  const emit = (node: RegexNode): void => {
    if (node.kind === 'char' || node.kind === 'assert') add(node);
    else if (node.kind === 'cat') node.items.forEach(emit);
    else if (node.kind === 'alt') {
      const fork = { kind: 'fork' as const, to: [] as number[] };
      add(fork);
      const ends = node.items.map((item) => {
        fork.to.push(steps.length);
        emit(item);
        const end = { kind: 'fork' as const, to: [] as number[] };
        add(end);
        return end;
      });
      for (const end of ends) end.to = [steps.length];
    } else {
      for (let i = 0; i < node.min; i++) emit(node.item);
      if (node.max === Number.POSITIVE_INFINITY) {
        const loop = { kind: 'fork' as const, to: [] as number[] };
        const at = add(loop);
        loop.to.push(steps.length);
        emit(node.item);
        add({ kind: 'fork', to: [at] });
        loop.to.push(steps.length);
      } else {
        const skips = [];
        for (let i = node.min; i < node.max; i++) {
          const skip = { kind: 'fork' as const, to: [steps.length + 1] };
          add(skip);
          skips.push(skip);
          emit(node.item);
        }
        for (const skip of skips) skip.to.push(steps.length);
      }
    }
  };
  emit(root);
  add({ kind: 'match' });
  return steps;
}

function holds(what: Assertion, before: Side, after: Side): boolean {
  switch (what) {
    case 'line-start':
      return before === 'edge';
    case 'line-end':
      return after === 'edge';
    case 'word-start':
      return before !== 'word' && after === 'word';
    case 'word-end':
      return before === 'word' && after !== 'word';
    case 'word-edge':
      return (before === 'word') !== (after === 'word');
    case 'no-word-edge':
      return (before === 'word') === (after === 'word');
  }
}

/** The steps reached before the character at a position, and what each next character leads to. */
interface State {
  readonly steps: readonly number[];
  readonly before: Side;
  readonly ahead: Partial<Record<Side, { chars: number[]; match: boolean }>>;
  readonly next: Map<number, State>;
}

const isStray = (c: number): boolean => c >= 0xd800 && c <= 0xdfff;
const sideOf = (c: number): Side => (!isStray(c) && isWord(c) ? 'word' : 'other');

/** The automaton of `steps`; `everywhere`: a match may begin at any position. */
class Automaton {
  readonly #steps: readonly Step[];
  readonly #everywhere: boolean;
  #states = new Map<string, State>();

  constructor(steps: readonly Step[], everywhere: boolean) {
    this.#steps = steps;
    this.#everywhere = everywhere;
  }

  state(steps: readonly number[], before: Side): State {
    const key = `${before} ${steps.join()}`;
    let state = this.#states.get(key);
    if (state === undefined) {
      if (this.#states.size >= MAX_STATES) {
        // Dropped whole; the lines still running hold their own state.
        for (const old of this.#states.values()) old.next.clear();
        this.#states = new Map();
      }
      state = { steps, before, ahead: {}, next: new Map() };
      this.#states.set(key, state);
    }
    return state;
  }

  start(before: Side): State {
    return this.state([0], before);
  }

  /** The characters `state` waits for, and whether a match ends here, before `after`. */
  ahead(state: State, after: Side): { chars: number[]; match: boolean } {
    const known = state.ahead[after];
    if (known !== undefined) return known;
    const chars: number[] = [];
    let match = false;
    const seen = new Set<number>();
    const pending = [...state.steps];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      if (seen.has(at)) continue;
      seen.add(at);
      const step = this.#steps[at]!;
      if (step.kind === 'char') chars.push(at);
      else if (step.kind === 'match') match = true;
      else if (step.kind === 'fork') pending.push(...step.to);
      else if (holds(step.what, state.before, after)) pending.push(at + 1);
    }
    chars.sort((a, b) => a - b);
    const ahead = { chars, match };
    state.ahead[after] = ahead;
    return ahead;
  }

  after(state: State, c: number): State {
    const known = state.next.get(c);
    if (known !== undefined) return known;
    const side = sideOf(c);
    const steps: number[] = this.#everywhere ? [0] : [];
    if (!isStray(c)) {
      for (const at of this.ahead(state, side).chars) {
        const step = this.#steps[at]!;
        if (step.kind === 'char' && step.test(c)) steps.push(at + 1);
      }
    }
    const next = this.state(steps, side);
    state.next.set(c, next);
    return next;
  }
}

/** The UTF-16 units of the character that ends at `at`. */
function widthBefore(line: string, at: number): 1 | 2 {
  const low = line.charCodeAt(at - 1);
  return low >= 0xdc00 && low <= 0xdfff && at > 1 && line.codePointAt(at - 2)! > 0xffff ? 2 : 1;
}

export interface LineMatcher {
  test(line: string): boolean;
  /** The leftmost-longest match beginning at `from` or later: its start and end. */
  find(line: string, from: number): readonly [number, number] | null;
}

/** `words`: as `-w`, a match has no word character on either side. */
export function lineMatcher(node: RegexNode, words = false): LineMatcher {
  const steps = compile(node);
  const search = new Automaton(steps, true);
  const anchored = new Automaton(steps, false);
  const sideAt = (line: string, at: number): Side =>
    at >= line.length ? 'edge' : sideOf(line.codePointAt(at)!);
  const sideBefore = (line: string, at: number): Side =>
    at === 0 ? 'edge' : sideOf(line.codePointAt(at - widthBefore(line, at))!);
  const matchesFrom = (line: string, from: number): boolean => {
    let state = search.start(sideBefore(line, from));
    for (let i = from; i < line.length; ) {
      const c = line.codePointAt(i)!;
      if (search.ahead(state, sideOf(c)).match) return true;
      state = search.after(state, c);
      i += c > 0xffff ? 2 : 1;
    }
    return search.ahead(state, 'edge').match;
  };
  /** The end of the longest match that begins at `start` and ends by `limit`; -1: none does. */
  const longest = (line: string, start: number, limit: number): number => {
    let end = -1;
    let state = anchored.start(sideBefore(line, start));
    for (let i = start; ; ) {
      // A match cut short ends before no word, nor at the line's end.
      const ahead = anchored.ahead(
        state,
        i < limit || i === line.length ? sideAt(line, i) : 'other',
      );
      if (ahead.match) end = i;
      if (i >= limit || ahead.chars.length === 0) return end;
      const c = line.codePointAt(i)!;
      state = anchored.after(state, c);
      i += c > 0xffff ? 2 : 1;
    }
  };
  const width = (text: string): number => encodeText(text).length;
  /**
   * `-w` at `start`: the longest match, else the next shorter that is not empty. A second match in
   * a line GNU grep shortens by the bytes before `from` too, so it misses some; so does this.
   */
  const longestWord = (line: string, start: number, from: number): number => {
    if (sideBefore(line, start) === 'word') return -1;
    let end = longest(line, start, line.length);
    while (end !== -1 && sideAt(line, end) === 'word') {
      if (end === start) return -1;
      let limit = end - widthBefore(line, end);
      const cut = width(line.slice(0, from));
      const room = width(line.slice(start, end)) - 1 - cut;
      while (limit > start && width(line.slice(start, limit)) > room) {
        limit -= widthBefore(line, limit);
      }
      if (limit <= start) return -1;
      end = longest(line, start, limit);
      if (end === start) return -1;
    }
    return end;
  };
  const find = (line: string, from: number): readonly [number, number] | null => {
    if (!matchesFrom(line, from)) return null;
    for (let start = from; start <= line.length; ) {
      const end = words ? longestWord(line, start, from) : longest(line, start, line.length);
      if (end !== -1) return [start, end];
      start += start < line.length && line.codePointAt(start)! > 0xffff ? 2 : 1;
    }
    return null;
  };
  return { test: (line) => (words ? find(line, 0) !== null : matchesFrom(line, 0)), find };
}

/** Texts one of which every match contains, for a look over a whole file; `null`: none known. */
export function requiredTexts(node: RegexNode): readonly string[] | null {
  if (node.kind === 'char') return node.text === undefined ? null : [node.text];
  if (node.kind === 'assert') return null;
  if (node.kind === 'repeat') return node.min > 0 ? requiredTexts(node.item) : null;
  if (node.kind === 'alt') {
    const each = node.items.map(requiredTexts);
    return each.every((texts) => texts !== null) ? each.flat() : null;
  }
  // The run of plain characters, or the item, whose shortest text is longest.
  const shortest = (texts: readonly string[]) => Math.min(...texts.map((text) => text.length));
  let best: readonly string[] | null = null;
  let run = '';
  for (const item of [...node.items, null]) {
    if (item?.kind === 'char' && item.text !== undefined) {
      run += item.text;
      continue;
    }
    const other = item === null ? null : requiredTexts(item);
    for (const texts of [run === '' ? null : [run], other]) {
      if (texts !== null && (best === null || shortest(texts) > shortest(best))) best = texts;
    }
    run = '';
  }
  return best;
}
