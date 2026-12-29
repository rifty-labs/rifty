/**
 * Runs a `_posix-regex.ts` tree over one line: whether it matches, and the leftmost-longest match.
 * An automaton built as it is needed, so no pattern makes it backtrack. A lone surrogate stands
 * for a byte that is not UTF-8 (`_line-text.ts`): nothing in a pattern matches it.
 */

import { NotImplementedError } from '@riftydev/io';
import { encodeText, encoder } from './_line-text.ts';
import { type Assertion, type CharTest, type RegexNode, isWord } from './_posix-regex.ts';

const MAX_DEPTH = 200;

/**
 * `alt`, but branches that begin with the same characters share them: a list of thousands of names
 * (`grep -f`) goes on from a character with the few steps it leads to.
 */
function anyOf(branches: readonly RegexNode[]): RegexNode {
  type Branch = readonly RegexNode[];
  const keyAt = (rest: Branch, at: number): string | undefined => {
    const node = rest[at];
    return node?.kind === 'char' ? node.key : node?.kind === 'assert' ? node.what : undefined;
  };
  /** `rests` from `at` on; before it they are alike. Past `MAX_DEPTH` nothing is shared: the stack is finite. */
  const join = (rests: readonly Branch[], at: number, depth: number): RegexNode => {
    if (depth > MAX_DEPTH) {
      return { kind: 'alt', items: rests.map((rest) => ({ kind: 'cat', items: rest.slice(at) })) };
    }
    const items: RegexNode[] = [];
    const byKey = new Map<string, Branch[]>();
    for (const rest of rests) {
      const key = keyAt(rest, at);
      const same = key === undefined ? undefined : byKey.get(key);
      if (same !== undefined) same.push(rest);
      else if (key !== undefined) byKey.set(key, [rest]);
      else items.push({ kind: 'cat', items: rest.slice(at) });
    }
    for (const same of byKey.values()) {
      const first = same[0]!;
      if (same.length === 1) {
        items.push({ kind: 'cat', items: first.slice(at) });
        continue;
      }
      let end = at + 1;
      for (let key = keyAt(first, end); key !== undefined; key = keyAt(first, end)) {
        if (same.some((rest) => keyAt(rest, end) !== key)) break;
        end++;
      }
      items.push({ kind: 'cat', items: [...first.slice(at, end), join(same, end, depth + 1)] });
    }
    return items.length === 1 ? items[0]! : { kind: 'alt', items };
  };
  return join(
    branches.map((node) => (node.kind === 'cat' ? node.items : [node])),
    0,
    0,
  );
}

type Step =
  | { readonly kind: 'char'; readonly test: CharTest }
  | { readonly kind: 'assert'; readonly what: Assertion }
  /** Goes on at each of `to`; the others go on at the next step. */
  | { readonly kind: 'fork'; to: number[]; tag?: number }
  | { readonly kind: 'match' };

/** What stands next to a position. */
type Side = 'edge' | 'word' | 'other';

/** Steps under a repeat. Above it a pattern (`(a{1000}){1000}`) is refused: grep itself does not come back. */
const MAX_STEPS = 100_000;
/** How many times a line is read for starts of matches before `startsOf` finds them all. */
const MAX_WASTE = 4;
/** The automaton starts over past this many states. */
const MAX_STATES = 4_000;

function compile(root: RegexNode): readonly Step[] {
  const steps: Step[] = [];
  let repeats = 0;
  let repeated = 0;
  const add = (step: Step): number => {
    if (repeats > 0 && ++repeated > MAX_STEPS) {
      throw new NotImplementedError('shell.grep.pattern-size', 'the pattern repeats too much');
    }
    return steps.push(step) - 1;
  };
  const emit = (node: RegexNode): void => {
    if (node.kind === 'char' || node.kind === 'assert') add(node);
    else if (node.kind === 'cat') {
      const { capture } = node;
      if (capture) add({ kind: 'fork', to: [steps.length + 1], tag: capture * 2 });
      node.items.forEach(emit);
      if (capture) add({ kind: 'fork', to: [steps.length + 1], tag: capture * 2 + 1 });
    } else if (node.kind === 'alt') {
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
      repeats++;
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
      repeats--;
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
/** For `\b` and its like glibc takes a stray byte for its Latin-1 character; for `-w` it is no word's. */
const sideOf = (c: number): Side => (isWord(isStray(c) ? c & 0xff : c) ? 'word' : 'other');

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
      else if (step.kind === 'fork') for (const to of step.to) pending.push(to);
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

const MIRROR = {
  'line-start': 'line-end',
  'line-end': 'line-start',
  'word-start': 'word-end',
  'word-end': 'word-start',
  'word-edge': 'word-edge',
  'no-word-edge': 'no-word-edge',
} as const;

/** Bash =~ needs submatches too. Replay only the winning span, visiting each step once per
 * position. Fork order prefers earlier alternatives and another repetition before its exit. */
export function captureMatch(node: RegexNode, text: string): string[] | undefined {
  const span = lineMatcher([node]).find(text, 0);
  if (!span) return;
  const [start, end] = span;
  const steps = compile(node);
  let groups = 0;
  for (const step of steps)
    if (step.kind === 'fork' && step.tag) groups = Math.max(groups, step.tag >> 1);
  if (!groups) return [text.slice(start, end)];
  type Path = { at: number; tags: number[] };
  let pending: Path[] = [{ at: 0, tags: [start, end] }];
  let before: Side =
    start === 0 ? 'edge' : sideOf(text.codePointAt(start - widthBefore(text, start))!);
  for (let pos = start; pos <= end; ) {
    const c = text.codePointAt(pos);
    const after = c === undefined ? 'edge' : sideOf(c);
    const next: Path[] = [];
    const seen = new Set<number>();
    while (pending.length) {
      const { at, tags } = pending.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const step = steps[at]!;
      if (step.kind === 'match') {
        if (pos === end)
          return Array.from({ length: groups + 1 }, (_, i) => {
            const from = tags[i * 2];
            return from === undefined ? '' : text.slice(from, tags[i * 2 + 1]);
          });
      } else if (step.kind === 'char') {
        if (c !== undefined && step.test(c)) next.push({ at: at + 1, tags });
      } else if (step.kind === 'assert') {
        if (holds(step.what, before, after)) pending.push({ at: at + 1, tags });
      } else {
        const copy = step.tag ? tags.slice() : tags;
        if (step.tag) copy[step.tag] = pos;
        for (let i = step.to.length - 1; i >= 0; i--) pending.push({ at: step.to[i]!, tags: copy });
      }
    }
    pending = next.reverse();
    before = after;
    pos += c !== undefined && c > 0xffff ? 2 : 1;
  }
  throw new Error('capture path lost');
}

/** The tree that matches the same texts read from their end. */
function mirrored(node: RegexNode): RegexNode {
  if (node.kind === 'char') return node;
  if (node.kind === 'assert') return { kind: 'assert', what: MIRROR[node.what] };
  if (node.kind === 'repeat') return { ...node, item: mirrored(node.item) };
  const items = node.items.map(mirrored);
  return { kind: node.kind, items: node.kind === 'cat' ? items.reverse() : items };
}

/** Matches any of `branches`. `words`: as `-w`, a match has no word character on either side. */
export function lineMatcher(branches: readonly RegexNode[], words = false): LineMatcher {
  const steps = compile(anyOf(branches));
  const search = new Automaton(steps, true);
  const anchored = new Automaton(steps, false);
  const sideAt = (line: string, at: number): Side =>
    at >= line.length ? 'edge' : sideOf(line.codePointAt(at)!);
  const sideBefore = (line: string, at: number): Side =>
    at === 0 ? 'edge' : sideOf(line.codePointAt(at - widthBefore(line, at))!);
  const matches = (line: string): boolean => {
    let state = search.start('edge');
    for (let i = 0; i < line.length; ) {
      const c = line.codePointAt(i)!;
      if (search.ahead(state, sideOf(c)).match) return true;
      state = search.after(state, c);
      i += c > 0xffff ? 2 : 1;
    }
    return search.ahead(state, 'edge').match;
  };
  /** Characters of the line at hand read from places where no match begins. */
  let wasted = 0;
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
      if (i >= limit || ahead.chars.length === 0) {
        if (end === -1) wasted += i - start;
        return end;
      }
      const c = line.codePointAt(i)!;
      state = anchored.after(state, c);
      i += c > 0xffff ? 2 : 1;
    }
  };
  const width = (text: string): number => {
    const bytes = encodeText(text);
    return typeof bytes === 'string' ? encoder.encode(bytes).length : bytes.length;
  };
  /** A word character begins, or ends, at `at`. */
  const wordAt = (line: string, at: number): boolean =>
    sideAt(line, at) === 'word' && !isStray(line.codePointAt(at)!);
  const wordBefore = (line: string, at: number): boolean =>
    at > 0 && wordAt(line, at - widthBefore(line, at));
  /**
   * `-w` at `start`: the longest match, else the next shorter that is not empty. A second match in
   * a line GNU grep shortens by the bytes before `from` too, so it misses some; so does this.
   */
  const longestWord = (line: string, start: number, from: number): number => {
    if (wordBefore(line, start)) return -1;
    let end = longest(line, start, line.length);
    while (end !== -1 && wordAt(line, end)) {
      let limit = end - widthBefore(line, end);
      const whole = width(line.slice(start, end));
      // A character is a byte or more: past that no width is needed to know there is no room.
      if (from >= whole) return -1;
      const room = whole - 1 - width(line.slice(0, from));
      while (limit > start && width(line.slice(start, limit)) > room) {
        limit -= widthBefore(line, limit);
      }
      if (limit <= start) return -1;
      end = longest(line, start, limit);
      if (end === start) return -1;
    }
    return end;
  };
  let backward: Automaton | undefined;
  let seen: { line: string; starts?: Uint8Array } | undefined;
  /** 1 where a match can begin, from one pass over the line from its end. */
  const startsOf = (line: string): Uint8Array => {
    backward ??= new Automaton(compile(anyOf(branches.map(mirrored))), true);
    const starts = new Uint8Array(line.length + 1);
    let state = backward.start('edge');
    for (let i = line.length; i > 0; ) {
      const width = widthBefore(line, i);
      const c = line.codePointAt(i - width)!;
      if (backward.ahead(state, sideOf(c)).match) starts[i] = 1;
      state = backward.after(state, c);
      i -= width;
    }
    if (backward.ahead(state, 'edge').match) starts[0] = 1;
    return starts;
  };
  const find = (line: string, from: number): readonly [number, number] | null => {
    if (seen?.line !== line) {
      seen = { line };
      wasted = 0;
    }
    for (let at = from; at <= line.length; at++) {
      // A long word is read again from every letter of it: past some of that the pass is cheaper.
      if (wasted > MAX_WASTE * line.length) {
        seen.starts ??= startsOf(line);
        at = seen.starts.indexOf(1, at);
        if (at === -1) return null;
      }
      const end = words ? longestWord(line, at, from) : longest(line, at, line.length);
      if (end !== -1) return [at, end];
      if (at < line.length && line.codePointAt(at)! > 0xffff) at++;
    }
    return null;
  };
  return {
    test: (line) => matches(line) && (!words || find(line, 0) !== null),
    find,
  };
}

/** Above it a look for each text is slower than the automaton. */
const MAX_TEXTS = 32;

/** Texts one of which every match contains, for a look over a whole file; `null`: none known, or many. */
export function requiredTexts(node: RegexNode): readonly string[] | null {
  if (node.kind === 'char') return node.text === undefined ? null : [node.text];
  if (node.kind === 'assert') return null;
  if (node.kind === 'repeat') return node.min > 0 ? requiredTexts(node.item) : null;
  if (node.kind === 'alt') {
    if (node.items.length > MAX_TEXTS) return null;
    const each = node.items.map(requiredTexts);
    if (!each.every((texts) => texts !== null)) return null;
    const all = each.flat();
    return all.length > MAX_TEXTS ? null : all;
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
