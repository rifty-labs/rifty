export interface HistoryCommit {
  /** Seconds. */
  readonly date: number;
  readonly parents: readonly string[];
}
/** `undefined`: the commit is lost, not in the repository. `needed`: a lost one rejects instead. */
export type ReadCommit = (id: string, needed: boolean) => Promise<HistoryCommit | undefined>;

/** Room is left, up to 40, for the parents that `visit` looks at ahead. */
const PATIENCE = 30;

interface Dated {
  readonly id: string;
  readonly date: number;
}

/** Takes each commit once; the newest is next, of equal dates the one added first. */
class Queue {
  readonly #added = new Set<string>();
  /** The next one last. */
  readonly #waiting: Dated[] = [];

  add(id: string, date: number): void {
    if (this.#added.has(id)) return;
    this.#added.add(id);
    let low = 0;
    let high = this.#waiting.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#waiting[middle]!.date < date) low = middle + 1;
      else high = middle;
    }
    this.#waiting.splice(low, 0, { id, date });
  }

  take(except?: ReadonlySet<string>): Dated | undefined {
    const at = this.#newest(except);
    return at < 0 ? undefined : this.#waiting.splice(at, 1)[0];
  }

  isWithin(ids: ReadonlySet<string>): boolean {
    return this.#newest(ids) < 0;
  }

  #newest(except?: ReadonlySet<string>): number {
    let at = this.#waiting.length - 1;
    while (at >= 0 && except?.has(this.#waiting[at]!.id)) at--;
    return at;
  }
}

/**
 * The commits of `from` that `others` do not have, in order. With `patience` it trusts the dates
 * after so many commits of `others` older than all of these; without, it goes on to the proof.
 */
async function ownCommits(
  from: string,
  others: readonly string[],
  read: ReadCommit,
  patience = Number.POSITIVE_INFINITY,
): Promise<string[]> {
  /** `undefined`: lost. */
  const commits = new Map<string, HistoryCommit | undefined>();
  /** `others` and their ancestors, as far as known; every other commit is own. */
  const theirs = new Set(others);
  /** Read, but its parents are not looked at yet. */
  const front = new Queue();

  /** An own commit without own parents, and its ancestors as far as known. */
  let bottom: string | undefined;
  let below = new Set<string>();

  const include = (set: Set<string>, ids: readonly string[]): void => {
    const left = [...ids];
    for (let id = left.pop(); id !== undefined; id = left.pop()) {
      if (set.has(id)) continue;
      set.add(id);
      left.push(...(commits.get(id)?.parents ?? []));
    }
  };
  const load = async (id: string, needed: boolean): Promise<HistoryCommit | undefined> => {
    if (commits.get(id) || (commits.has(id) && !needed)) return commits.get(id);
    const commit = await read(id, needed);
    commits.set(id, commit);
    for (const set of [theirs, below]) if (set.has(id)) include(set, commit?.parents ?? []);
    return commit;
  };
  const visit = async (id: string, needed: boolean): Promise<void> => {
    const commit = await load(id, needed);
    if (!commit) return;
    let { date } = commit;
    if (!theirs.has(id)) {
      for (const parent of commit.parents) {
        const older = await load(parent, false);
        if (!older || older.date <= commit.date) continue;
        // One of the two dates is wrong. This one, if the grandparents are newer too.
        for (const next of older.parents) {
          date = Math.max(date, (await load(next, false))?.date ?? date);
        }
      }
    }
    front.add(id, date);
  };

  const sure = new Set<string>();
  const unsure = [from];
  /**
   * Whether all own commits are surely own. A bottom is, once the whole front is below it: nothing
   * unread can lead to it. So is every commit above a sure one.
   */
  const allSure = (): boolean => {
    for (let id = unsure.at(-1); id !== undefined; id = unsure.at(-1)) {
      const commit = commits.get(id);
      if (commit && !theirs.has(id)) {
        const own = commit.parents.filter((parent) => !theirs.has(parent) && commits.get(parent));
        const open = own.find((parent) => !sure.has(parent));
        if (open !== undefined) {
          unsure.push(open);
          continue;
        }
        if (own.length === 0) {
          if (bottom !== id) {
            bottom = id;
            below = new Set();
            include(below, commit.parents);
          }
          if (!front.isWithin(below)) return false;
        }
      }
      sure.add(id);
      unsure.pop();
    }
    return true;
  };

  await visit(from, true);
  for (const id of others) await visit(id, true);
  /** To the proof; every commit on the way must be there. */
  const exact = patience === Number.POSITIVE_INFINITY;
  let oldest = Number.POSITIVE_INFINITY;
  let spare = patience;
  for (;;) {
    const ownRead = front.isWithin(theirs);
    if (ownRead && (spare === 0 || allSure())) break;
    // What is below the bottom only helps the proof.
    const { id, date } = front.take(ownRead && !exact ? below : undefined)!;
    if (!theirs.has(id)) oldest = Math.min(oldest, date);
    else if (ownRead && date < oldest) spare--;
    for (const parent of commits.get(id)!.parents) await visit(parent, exact);
  }

  const list: string[] = [];
  const left = new Queue();
  if (!theirs.has(from)) left.add(from, 0);
  for (let next = left.take(); next; next = left.take()) {
    list.push(next.id);
    for (const parent of commits.get(next.id)!.parents) {
      const { date } = (await load(parent, true))!;
      if (!theirs.has(parent)) left.add(parent, date);
    }
  }
  return list;
}

/** How many commits only `one` has (with its ancestors), and how many only `other`. */
export async function apart(
  one: string,
  other: string,
  read: ReadCommit,
): Promise<{ ahead: number; behind: number }> {
  const commits = new Map<string, HistoryCommit | undefined>();
  const load: ReadCommit = async (id, needed) => {
    if (commits.get(id) || (commits.has(id) && !needed)) return commits.get(id);
    const commit = await read(id, needed);
    commits.set(id, commit);
    return commit;
  };
  const ahead = await ownCommits(one, [other], load);
  const behind = await ownCommits(other, [one], load);
  // Where the sides meet nothing is counted, but a lost parent rejects there too.
  const seen = new Set([one, other]);
  for (const id of [...ahead, ...behind]) {
    for (const parent of commits.get(id)!.parents) seen.add(parent);
  }
  for (const id of seen) for (const parent of commits.get(id)!.parents) await load(parent, true);
  return { ahead: ahead.length, behind: behind.length };
}

/** Of `from` and its ancestors those that none of `others` is or has as an ancestor. */
export async function leftBehind(
  from: string,
  others: readonly string[],
  read: ReadCommit,
): Promise<string[]> {
  return ownCommits(from, others, read, PATIENCE);
}
