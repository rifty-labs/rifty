// Git history over the API: main's first-parent chain (when each commit reached main) and
// "does run B's tree carry run A's diff" — the second clause of goal I2.
import { IncompleteDataError } from './github.mjs';

/**
 * @typedef {import('./source.mjs').RefUpdate} RefUpdate
 * @typedef {import('./source.mjs').Commit & { at: string, update: RefUpdate }} MainCommit
 *   reached main at `at`, brought by `update`
 * @typedef {{ chain: MainCommit[], update(sha: string): RefUpdate | undefined, tipBefore(t: string): string | null, mergeShas: Set<string> }} Main
 * @typedef {{ head_sha: string, head_branch: string, created_at: string, event: string }} TreeRun
 */

/** `gh-readonly-queue/main/pr-<N>-<base sha>` → N */
export const queuedPr = (/** @type {string} */ branch) =>
  Number(/^gh-readonly-queue\/[^/]+\/pr-(\d+)-/.exec(branch)?.[1] ?? Number.NaN);

/** `gh-readonly-queue/main/pr-<N>-<base sha>` → the commit the candidate is built on: main's tip,
 * or — queue build concurrency > 1 — the head of the candidate ahead of it. */
export const queuedBase = (/** @type {string} */ branch) =>
  /^gh-readonly-queue\/[^/]+\/pr-\d+-(.+)$/.exec(branch)?.[1] ?? null;

const MAX_PUSH = 1000; // commits one ref update may bring; past it the walk left main's chain

/**
 * Main's first-parent chain, oldest first, each commit with the time GitHub moved `main` onto it
 * (the repository activity log: every push, PR merge, branch creation). The chain reaches back to
 * main's tip at `since`. A log whose updates do not chain (`before` ≠ the previous `after`, a
 * force push) or that stops short of `since` is incomplete data — never a guessed arrival.
 * @param {import('./source.mjs').Source} source
 * @param {string} since ISO
 * @returns {Promise<Main>}
 */
export async function loadMain(source, since) {
  const log = await source.mainLog(since); // newest first
  if (!log.length) throw new IncompleteDataError('main activity log empty');
  const bySha = new Map((await source.mainCommits(since)).map((c) => [c.sha, c]));
  const tips = new Set(log.map((u) => u.after));
  /** @type {MainCommit[]} */
  const chain = [];
  for (const [i, u] of log.entries()) {
    const older = log[i + 1];
    // re-created in the window after a deletion: main's history before it is not its first parents
    if (u.type === 'branch_deletion' || (u.type === 'branch_creation' && older && u.at >= since))
      throw new IncompleteDataError(`main activity log: main deleted and re-created at ${u.at}`);
    if (older ? older.after !== u.before : u.at >= since && u.type !== 'branch_creation')
      throw new IncompleteDataError(
        `main activity log: ${u.type} at ${u.at} (${u.before.slice(0, 9)} → ${u.after.slice(0, 9)}) does not follow ${older ? older.after.slice(0, 9) : 'anything served'}`,
      );
    // main's tip at `since`: only the commit itself is needed
    const stop = u.at < since || u.type === 'branch_creation' ? u.after : u.before;
    /** @type {string | undefined} */
    let sha = u.after;
    for (let n = 0; sha !== stop || n === 0; n++) {
      if (sha === undefined || n === MAX_PUSH || (n > 0 && tips.has(sha)))
        throw new IncompleteDataError(
          `main activity log: ${u.after.slice(0, 9)}'s first parents never reach ${u.before.slice(0, 9)}`,
        );
      const c = bySha.get(sha) ?? (await source.commit(sha));
      if (!c) throw new IncompleteDataError(`main commit ${sha} missing from the API`);
      chain.push({ ...c, at: u.at, update: u });
      if (sha === stop) break;
      sha = c.parents[0];
    }
    if (stop === u.after) break;
  }
  chain.reverse();
  const by = new Map(chain.map((c) => [c.sha, c.update]));
  return {
    chain,
    mergeShas: new Set(by.keys()),
    update: (sha) => by.get(sha),
    // main's tip just before t; null before the chain's start
    tipBefore(t) {
      let tip = null;
      for (const c of chain) if (c.at < t) tip = c.sha;
      return tip;
    },
  };
}

/**
 * @template {TreeRun} R
 * @param {import('./source.mjs').Source} source
 * @param {Main} main
 * @param {R[]} runs the window's runs: a candidate's stack is read off them
 */
export function ancestry(source, main, runs) {
  /** @type {Map<string, Promise<boolean | null>>} */
  const memo = new Map();
  const candidate = new Map(
    runs.filter((r) => r.event === 'merge_group').map((r) => [r.head_sha, r]),
  );
  /**
   * The candidates a queue candidate is built on that have not landed, nearest first (build
   * concurrency > 1): its tree carries their PRs' changes until the one ahead is main's commit.
   * One the window does not hold ends the stack.
   * @param {TreeRun} run
   * @returns {R[]}
   */
  function ahead(run) {
    /** @type {R[]} */
    const out = [];
    for (let r = run; r.event === 'merge_group'; ) {
      const base = queuedBase(r.head_branch);
      const next = base === null || main.mergeShas.has(base) ? undefined : candidate.get(base);
      if (!next || out.includes(next)) break;
      out.push(next);
      r = next;
    }
    return out;
  }
  /**
   * True when `other`'s tree holds none of `run`'s own commits (those reachable from its head and
   * not from its base): merge-base(other, head) is an ancestor of that base. null = the API no
   * longer has a commit (force-pushed away): undecidable.
   * Base: main's tip when the run was created; a queue candidate's is the commit its stack is
   * built on once that is main's (a candidate that landed: its change is main's, no longer
   * this run's own). The commits of the stack that did not land count as its own (`ahead`).
   * @param {TreeRun} run
   * @param {string} other head sha of the other run
   */
  function lacksDiff(run, other) {
    // a push to main: main before that update (its `before`), its own commits excluded
    const pushed = run.event === 'push' ? main.update(run.head_sha) : undefined;
    const root = [run, ...ahead(run)].at(-1) ?? run;
    const built = root.event === 'merge_group' ? queuedBase(root.head_branch) : null;
    const base = pushed
      ? pushed.before
      : built !== null && main.mergeShas.has(built)
        ? built
        : main.tipBefore(run.created_at);
    const key = `${run.head_sha}|${base}|${other}`;
    let p = memo.get(key);
    if (!p) {
      p = (async () => {
        if (base === null) return null;
        const mb = await source.compare(run.head_sha, other);
        if (!mb) return null;
        if (mb.merge_base === base) return true;
        const up = await source.compare(mb.merge_base, base);
        if (!up) return null;
        return up.status === 'ahead';
      })();
      memo.set(key, p);
    }
    return p;
  }
  return { lacksDiff, ahead };
}
