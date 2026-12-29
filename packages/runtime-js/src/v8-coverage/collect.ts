/**
 * V8's block coverage out of its counters: the passes of `src/debug/debug-coverage.cc`
 * (V8 13.6, BSD-3-Clause), in its order.
 */
import type { CoveredFunction } from './ranges.ts';

export interface CoverageRange {
  startOffset: number;
  endOffset: number;
  count: number;
}
export interface FunctionCoverage {
  functionName: string;
  isBlockCoverage: boolean;
  ranges: CoverageRange[];
}

interface Block {
  start: number;
  end: number;
  count: number;
}
interface Visited {
  readonly block: Block;
  readonly parent: Block;
  readonly previous: Block | undefined;
  readonly next: Block | undefined;
  /** The next one, when it starts inside the parent. */
  readonly inside: Block | undefined;
  readonly top: boolean;
}

const nested = (a: Block, b: Block): number => a.start - b.start || b.end - a.end;

/** V8's `CoverageBlockIterator`: `visit` answers `true` for a block to delete. */
function pass(root: Block, blocks: Block[], visit: (at: Visited) => boolean): Block[] {
  const kept: Block[] = [];
  const nesting: Block[] = [root];
  let deleted = true;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i] as Block;
    if (!deleted) nesting.push(kept[kept.length - 1] as Block);
    while (nesting.length > 1 && (nesting[nesting.length - 1] as Block).end <= block.start)
      nesting.pop();
    const parent = nesting[nesting.length - 1] as Block;
    const next = blocks[i + 1];
    deleted = visit({
      block,
      parent,
      previous: blocks[i - 1],
      next,
      inside: next && next.start < parent.end ? next : undefined,
      top: nesting.length === 1,
    });
    if (!deleted) kept.push(block);
  }
  return kept;
}

function rangesOf(root: Block, slots: Block[]): Block[] {
  const run = (visit: (at: Visited) => boolean): void => {
    blocks = pass(root, blocks, visit);
  };
  const mergeConsecutive = (): void =>
    run(({ block, inside }) => {
      if (inside?.start !== block.end || inside.count !== block.count) return false;
      inside.start = block.start;
      return true;
    });
  let blocks = slots.sort(nested);
  run(
    ({ block, previous }) =>
      previous !== undefined && block.end === -1 && block.start === previous.start,
  );
  run(({ block, parent, inside, top }) => {
    if (block.start >= root.end) return true;
    if (block.end === -1) block.end = inside ? inside.start : top ? parent.end - 1 : parent.end;
    return false;
  });
  mergeConsecutive();
  blocks.sort(nested);
  run(({ block, next }) => {
    if (next?.start !== block.start || next.end !== block.end) return false;
    next.count = Math.max(block.count, next.count);
    return true;
  });
  run(({ block, parent }) => parent.count === block.count);
  mergeConsecutive();
  run(({ block, parent }) => block.count === 0 && parent.count === 0);
  run(({ block }) => block.start === block.end);
  return blocks;
}

/**
 * `ran`: the functions that ever ran, kept from one take to the next. `before`: the counters whose
 * calls are not told for themselves.
 */
export function collectCoverage(
  functions: readonly CoveredFunction[],
  counters: ArrayLike<number>,
  base: number,
  ran: Set<CoveredFunction>,
  before?: ArrayLike<number>,
): FunctionCoverage[] {
  const nesting: Block[] = [];
  const result: FunctionCoverage[] = [];
  for (const covered of [...functions].sort(nested as never)) {
    const root = {
      start: covered.start,
      end: covered.end,
      count: counters[base + covered.at] as number,
    };
    if (root.count > 0) ran.add(covered);
    let compiled: CoveredFunction | undefined = covered;
    while (compiled && !ran.has(compiled)) compiled = compiled.eagerIn;
    const isBlockCoverage = compiled !== undefined;
    const blocks = isBlockCoverage
      ? rangesOf(
          root,
          covered.slots.map(({ start, end, at }) => ({
            start,
            end,
            count: counters[base + at] as number,
          })),
        )
      : [];
    while (nesting.length > 0 && (nesting[nesting.length - 1] as Block).end <= root.start)
      nesting.pop();
    const called = root.count > (before?.[base + covered.at] ?? 0);
    if (!called && !nesting[nesting.length - 1]?.count && blocks.length === 0) continue;
    nesting.push(root);
    result.push({
      functionName: covered.name,
      isBlockCoverage,
      ranges: [root, ...blocks].map(({ start, end, count }) => ({
        startOffset: start,
        endOffset: end,
        count,
      })),
    });
  }
  return result;
}
