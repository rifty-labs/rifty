export interface HistoryCommit {
  /** Seconds. */
  readonly date: number;
  readonly parents: readonly string[];
}
/**
 * `mayBeLost`: pass `true` only for an ancestor of `others` (not for the ids in `others`): the
 * answer may then be `undefined`, the commit is not in the repository. With `false` a lost commit
 * rejects.
 */
export type ReadCommit = (id: string, mayBeLost: boolean) => Promise<HistoryCommit | undefined>;

/** Reads made after the answer looks settled: wrong dates may still hide a common ancestor. */
const SPARE_READS = 20;

/** Takes each commit once; the newest is next, of equal dates the one added first. */
class Queue {
  readonly added = new Set<string>();
  /** The next one last. */
  readonly #waiting: { readonly id: string; readonly date: number }[] = [];

  get next(): { readonly id: string; readonly date: number } | undefined {
    return this.#waiting.at(-1);
  }

  add(id: string, date: number): void {
    if (this.added.has(id)) return;
    this.added.add(id);
    let low = 0;
    let high = this.#waiting.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#waiting[middle]!.date < date) low = middle + 1;
      else high = middle;
    }
    this.#waiting.splice(low, 0, { id, date });
  }

  removeNext(): void {
    this.#waiting.pop();
  }
}

export async function onlyIn(
  from: string,
  others: readonly string[],
  read: ReadCommit,
): Promise<string[]> {
  const commits = new Map<string, HistoryCommit>();
  const failures = new Map<string, unknown>();
  const visit = async (queue: Queue, id: string, mayBeLost: boolean): Promise<void> => {
    const commit = commits.get(id) ?? (await read(id, mayBeLost));
    if (!commit) return;
    commits.set(id, commit);
    queue.add(id, commit.date);
  };

  const ours = new Queue();
  const theirs = new Queue();
  await visit(ours, from, false);
  for (const id of others) await visit(theirs, id, false);

  let oldest = Number.POSITIVE_INFINITY;
  let spare = SPARE_READS;
  for (;;) {
    if (theirs.added.has(from)) return [];
    const own = ours.next;
    const other = theirs.next;
    if (own && theirs.added.has(own.id)) {
      ours.removeNext();
    } else if (own && !(other && other.date >= own.date)) {
      ours.removeNext();
      oldest = Math.min(oldest, own.date);
      for (const id of commits.get(own.id)!.parents) {
        // Not final: `own` may turn out to be theirs.
        await visit(ours, id, false).catch((error: unknown) => failures.set(id, error));
      }
    } else if (other) {
      const settled = !own && other.date < oldest;
      if (settled && spare <= 0) break;
      theirs.removeNext();
      const before = commits.size;
      for (const id of commits.get(other.id)!.parents) await visit(theirs, id, true);
      if (settled) spare -= commits.size - before;
    } else {
      break;
    }
  }

  const list: string[] = [];
  const left = new Queue();
  left.add(from, commits.get(from)!.date);
  for (let next = left.next; next; next = left.next) {
    left.removeNext();
    list.push(next.id);
    for (const id of commits.get(next.id)!.parents) {
      if (theirs.added.has(id)) continue;
      const commit = commits.get(id);
      if (!commit) throw failures.get(id);
      left.add(id, commit.date);
    }
  }
  return list;
}
