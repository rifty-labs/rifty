export interface HistoryCommit {
  /** Seconds. */
  readonly date: number;
  readonly parents: readonly string[];
}
/** `undefined`: the commit is lost, not in the repository. `needed`: a lost one rejects instead. */
export type ReadCommit = (id: string, needed: boolean) => Promise<HistoryCommit | undefined>;

const WEEK = 7 * 24 * 3600;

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

  take(): Dated | undefined {
    return this.#waiting.pop();
  }

  newestOutside(ids: ReadonlySet<string>): Dated | undefined {
    let at = this.#waiting.length - 1;
    while (at >= 0 && ids.has(this.#waiting[at]!.id)) at--;
    return this.#waiting[at];
  }
}

/**
 * The commits of `from` that `others` do not have, in order. `exact`: whatever the dates are, and a
 * lost commit on the way rejects. Else no commit is taken to be dated over a week too early.
 */
async function ownCommits(
  from: string,
  others: readonly string[],
  read: ReadCommit,
  exact: boolean,
  /** What is read already; `undefined`: lost. */
  commits = new Map<string, HistoryCommit | undefined>(),
): Promise<string[]> {
  /** Adds commits and their ancestors, as far as known. */
  const include = (set: Set<string>, ids: readonly string[]): void => {
    const left = [...ids];
    for (let id = left.pop(); id !== undefined; id = left.pop()) {
      if (set.has(id)) continue;
      set.add(id);
      left.push(...(commits.get(id)?.parents ?? []));
    }
  };
  /** `others` and their ancestors; every other commit is own. */
  const theirs = new Set<string>();
  include(theirs, others);
  /** An own commit without own parents, and its ancestors. */
  let bottom: string | undefined;
  let below = new Set<string>();

  const load = async (id: string, needed: boolean): Promise<HistoryCommit | undefined> => {
    if (commits.get(id) || (commits.has(id) && !needed)) return commits.get(id);
    const commit = await read(id, needed);
    commits.set(id, commit);
    for (const set of [theirs, below]) if (set.has(id)) include(set, commit?.parents ?? []);
    return commit;
  };
  /** A commit is as new as its parents, whatever its own date says. */
  const dateOf = ({ date, parents }: HistoryCommit): number =>
    Math.max(date, ...parents.map((parent) => commits.get(parent)?.date ?? date));

  /** Read, but its parents are not walked to yet. */
  const front = new Queue();
  const visit = async (id: string, needed: boolean): Promise<void> => {
    const commit = await load(id, needed);
    if (!commit) return;
    // A commit dated far back must not wait for all the rest. `others` can be many: `exact` has one.
    if (exact || !theirs.has(id)) for (const parent of commit.parents) await load(parent, false);
    front.add(id, dateOf(commit));
  };

  const sure = new Set<string>();
  const unsure = [from];
  /**
   * Whether all own commits are surely own. A bottom is when each commit of the front is below it
   * or too old to be above it; and so is every commit above a sure one.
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
          const rival = front.newestOutside(below);
          if (rival && (exact || rival.date >= dateOf(commit) - WEEK)) return false;
        }
      }
      sure.add(id);
      unsure.pop();
    }
    return true;
  };

  await visit(from, true);
  for (const id of others) await visit(id, true);
  while (front.newestOutside(theirs) || !allSure()) {
    const { parents } = commits.get(front.take()!.id)!;
    for (const parent of parents) await visit(parent, exact);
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
  const ahead = await ownCommits(one, [other], read, true, commits);
  const behind = await ownCommits(other, [one], read, true, commits);
  // Where the sides meet nothing is counted, but a lost parent rejects there too.
  const seen = new Set([one, other]);
  for (const id of [...ahead, ...behind]) {
    for (const parent of commits.get(id)!.parents) seen.add(parent);
  }
  for (const id of seen) {
    for (const parent of commits.get(id)!.parents) {
      if (!commits.get(parent)) commits.set(parent, await read(parent, true));
    }
  }
  return { ahead: ahead.length, behind: behind.length };
}

/** Of `from` and its ancestors those that none of `others` is or has as an ancestor. */
export async function leftBehind(
  from: string,
  others: readonly string[],
  read: ReadCommit,
): Promise<string[]> {
  return ownCommits(from, others, read, false);
}
