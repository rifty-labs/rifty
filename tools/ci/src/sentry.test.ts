import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import RegistryLaneReporter from '../../registry/src/lane-reporter.ts';
// @ts-expect-error plain .mjs module without type declarations
import { IncompleteDataError } from './github.mjs';
// @ts-expect-error plain .mjs module without type declarations
import { readLog } from './log-reader.mjs';
// @ts-expect-error plain .mjs module without type declarations
import { sentryRun } from './sentry-cli.mjs';
// @ts-expect-error plain .mjs module without type declarations
import { fileOccurrences, stateOf } from './sentry-issues.mjs';
// @ts-expect-error plain .mjs module without type declarations
import { collect, introducer } from './sentry.mjs';

// An in-memory GitHub (the API boundary), the window the last 7 days before TO.
const TO = '2026-12-06T00:00:00Z';
const REPO = 'o/r';
const t = (h: number) =>
  new Date(Date.parse(TO) - (7 * 24 - h) * 3600e3).toISOString().replace('.000Z', 'Z');

type Job = {
  id: number;
  name: string;
  run_attempt: number;
  status: string;
  conclusion: string;
  created_at: string;
  started_at: string;
  completed_at: string;
  runner_name: string;
};

function world() {
  // main: m0 before the window. PR heads: p1 and p1b (b1, rebased), p2 (b2), fork f1 — all on m0.
  const anc: Record<string, string[]> = {
    m0: ['m0'],
    p1: ['m0', 'p1'],
    p1b: ['m0', 'p1b'],
    p2: ['m0', 'p2'],
    p3: ['m0', 'p3'],
    f1: ['m0', 'f1'],
    // merge-queue candidate of PR head p1 on main m0 (merge commit: both parents)
    q1: ['m0', 'p1', 'q1'],
    // main moved to m1; PR 5 rebased onto it (p1c) and queued again (q2)
    m1: ['m0', 'm1'],
    p1c: ['m0', 'm1', 'p1c'],
    q2: ['m0', 'm1', 'p1c', 'q2'],
    // queue build concurrency > 1: PR 6's candidate built on PR 5's (q1) before q1 lands, PR 8's
    // on PR 6's; q7 = PR 7's candidate on q1; p9 = a branch standing on PR 5's head
    p6: ['m0', 'p6'],
    q6: ['m0', 'p1', 'q1', 'p6', 'q6'],
    p8: ['m0', 'p8'],
    q8: ['m0', 'p1', 'q1', 'p6', 'q6', 'p8', 'q8'],
    p7: ['m0', 'p7'],
    q7: ['m0', 'p1', 'q1', 'p7', 'q7'],
    p9: ['m0', 'p1', 'p9'],
    // a PR cut from main once PR 5's candidate q1 landed
    p10: ['m0', 'p1', 'q1', 'p10'],
    // the same stack on main at m1, the PR heads still cut from m0: k1 (PR 5), k6 (PR 6 on k1),
    // k8 (PR 8 on k6); k1r, k6r = PR 5, PR 6 queued again on m1
    k1: ['m0', 'm1', 'p1', 'k1'],
    k6: ['m0', 'm1', 'p1', 'k1', 'p6', 'k6'],
    k8: ['m0', 'm1', 'p1', 'k1', 'p6', 'k6', 'p8', 'k8'],
    k1r: ['m0', 'm1', 'p1', 'k1r'],
    k6r: ['m0', 'm1', 'p6', 'k6r'],
  };
  // two merges of one PR head behind main have two merge bases (the head, main's tip): GitHub's
  // compare names one — main's in 30 of this repo's 31 such candidate pairs (2026-12-19, e.g.
  // f91687432f…6628abc626 → eef3413d2f), the head in 1 — a row sets the pair it needs
  const mergeBases = new Map<string, string>();
  const runs: Array<Record<string, unknown>> = [];
  const jobs = new Map<number, Job[] | null>();
  const logs = new Map<number, string | null>();
  let id = 1;
  let jid = 1000;
  /** One gating run: `reds` = job name → its log (null: log gone). */
  const run = (
    head: string,
    branch: string,
    h: number,
    reds: Record<string, string | null>,
    o: { event?: string; repo?: string; extra?: string[]; conclusion?: string } = {},
  ) => {
    const rid = id++;
    const mk = (name: string, conclusion: string): Job => ({
      id: jid++,
      name,
      run_attempt: 1,
      status: 'completed',
      conclusion,
      created_at: t(h),
      started_at: t(h),
      completed_at: t(h + 1),
      runner_name: 'r',
    });
    const js = [
      mk('Change scope', 'success'),
      mk('lint-and-typecheck', 'success'),
      ...Object.keys(reds).map((n) => mk(n, 'failure')),
      ...(o.extra ?? []).map((n) => mk(n, o.conclusion ?? 'failure')),
      mk('CI gate', 'failure'),
    ];
    for (const j of js) if (j.name in reds) logs.set(j.id, reds[j.name] ?? null);
    runs.push({
      id: rid,
      workflow: 'CI',
      event: o.event ?? 'pull_request',
      head_sha: head,
      head_branch: branch,
      created_at: t(h),
      run_attempt: 1,
      run_started_at: t(h),
      status: 'completed',
      conclusion: 'failure',
      head_repo: o.repo ?? REPO,
    });
    jobs.set(rid, js);
    return rid;
  };
  /** One scheduled `nightly` run on main: job name → conclusion; `log` = job name → its log. */
  const nightly = (
    h: number,
    conclusions: Record<string, string>,
    log: Record<string, string | null> = {},
  ) => {
    const rid = id++;
    const js = Object.entries(conclusions).map(([name, conclusion]) => ({
      id: jid++,
      name,
      run_attempt: 1,
      status: 'completed',
      conclusion,
      created_at: t(h),
      started_at: t(h),
      completed_at: t(h + 1),
      runner_name: 'r',
    }));
    for (const j of js) if (j.name in log) logs.set(j.id, log[j.name] ?? null);
    const red = js.some((j) => j.conclusion !== 'success');
    runs.push({
      ...{ id: rid, workflow: 'nightly', event: 'schedule', head_sha: 'm0', head_branch: 'main' },
      ...{ created_at: t(h), run_attempt: 1, run_started_at: t(h), status: 'completed' },
      ...{ conclusion: red ? 'failure' : 'success', head_repo: REPO },
    });
    jobs.set(rid, js);
    return rid;
  };
  const source = {
    runs: async () => runs,
    jobs: async (r: { id: number }) => jobs.get(r.id) ?? null,
    log: async (j: number) => {
      const t = logs.get(j);
      return t == null ? null : readLog(t);
    },
    compare: async (a: string, b: string) => {
      const of = (x: string) => anc[x] ?? [];
      const common = of(a).filter((x) => of(b).includes(x));
      const mb =
        mergeBases.get(`${a}|${b}`) ??
        mergeBases.get(`${b}|${a}`) ??
        (common.find((c) => common.every((d) => of(c).includes(d))) as string);
      const st = a === b ? 'identical' : of(b).includes(a) ? 'ahead' : 'diverged';
      return { status: st, merge_base: mb, files: [] };
    },
    mainLog: async () => [{ before: '0', after: 'm0', at: t(-48), type: 'branch_creation' }],
    mainCommits: async () => [],
    commit: async (sha: string) =>
      sha === 'm0' ? { sha, date: t(-48), parents: [] as string[] } : null,
    tree: async () => [
      'packages/a/tests/x.test.ts',
      'tests/browser-unit/y.spec.ts',
      'tools/node-parity-runner/cases/fs/c.case.ts',
      'packages/a/tests/twin.test.ts',
      'packages/b/tests/twin.test.ts',
    ],
    fileCommits: async (path: string, _ref: string, since: string, until: string) => {
      expect(Date.parse(until) - Date.parse(since)).toBe(72 * 3600e3);
      return path === 'packages/a/tests/x.test.ts' ? ['c1', 'c2'] : [];
    },
    commitPulls: async (sha: string) => (sha === 'c1' ? [41] : [42, 41]),
    // PR 5 = branch b1, closed (merged): GitHub's run `pull_requests` is empty by now
    pulls: async () => [
      {
        number: 5,
        base_ref: 'main',
        head_ref: 'b1',
        head_sha: 'p1c',
        created_at: t(-10),
        closed_at: t(20),
        merged_at: t(20),
        merge_commit_sha: 'q2',
      },
      {
        number: 6,
        base_ref: 'main',
        head_ref: 'b6',
        head_sha: 'p6',
        created_at: t(-10),
        closed_at: null,
        merged_at: null,
        merge_commit_sha: null,
      },
    ],
  };
  /** main moved onto `sha` (first parent m0) at t(h) */
  const mainMoved = (sha: string, h: number, parents = ['m0']) => {
    const commit = source.commit;
    source.mainLog = async () => [
      { before: 'm0', after: sha, at: t(h), type: 'push' },
      { before: '0', after: 'm0', at: t(-48), type: 'branch_creation' },
    ];
    source.commit = async (x: string) => (x === sha ? { sha, date: t(h), parents } : commit(x));
  };
  return { run, nightly, source, jobs, logs, mergeBases, mainMoved };
}

const vitest = (...ids: string[]) =>
  ids
    .map((i) => {
      const [file, ...title] = i.split(' > ');
      return ` FAIL |node| ${file} > ${title.join(' > ')}\nAssertionError: expected 2 to be 1 (${i})\n`;
    })
    .join('');
const pw = (file: string, title: string) =>
  `  1 failed\n    [chromium] › ${file}:3:1 › ${title} \n\n  1) [chromium] › ${file}:3:1 › ${title} ───\n\n    Error: boom\n`;

const X = 'packages/a/tests/x.test.ts > suite > flaky';
const unit = (...ids: string[]) => ({ 'unit-and-conformance (run)': vitest(...ids) });
const go = (w: ReturnType<typeof world>, runId: number, all = false) =>
  collect(w.source, { repo: REPO, to: TO, runId, all });

const QUEUE = 'gh-readonly-queue/main/pr-5-m0';
const mg = { event: 'merge_group' };
const notFiled = (c: { rows: Array<{ run: number; outcome: string }> }, runs: number[]) => {
  for (const run of runs)
    expect(c.rows.find((x) => x.run === run)?.outcome, String(run)).toMatch(/^not filed/);
};

// an in-memory GitHub issues API (the network boundary); the writer is real
function issues() {
  type Issue = {
    number: number;
    title: string;
    body: string;
    state: string;
    closed_at: string | null;
  };
  const all: Issue[] = [];
  const comments: number[] = [];
  const store = {
    list: async () => all.map((i) => ({ ...i })),
    create: async ({ title, body }: { title: string; body: string }) =>
      all.push({ number: all.length + 1, title, body, state: 'open', closed_at: null }),
    update: async (n: number, p: { body?: string }) => {
      if (p.body !== undefined) (all[n - 1] as Issue).body = p.body;
    },
    comment: async (n: number) => {
      comments.push(n);
    },
  };
  return { all, comments, store };
}

describe('flake-sentry: a red test job, by the throughput report rules', () => {
  it('files an id also red on a tree without this diff, with its assertion line', async () => {
    const w = world();
    w.run('m0', 'main', 1, { 'unit-and-conformance (run)': vitest(X) }, { event: 'push' });
    const r = w.run('p1', 'b1', 5, { 'unit-and-conformance (run)': vitest(X) });
    const c = await go(w, r);
    expect(c.occurrences).toEqual([
      expect.objectContaining({
        sig: `test:${X}`,
        run: r,
        branch: 'b1',
        created: t(5),
        assertion: `AssertionError: expected 2 to be 1 (${X})`,
      }),
    ]);
    expect(c.rows).toEqual([expect.objectContaining({ run: r, what: X })]);
    expect(c.rows[0].outcome).toMatch(/^filed: /);
  });

  it('never files an id red only on its own PR branch, rebased or not (PR-caused)', async () => {
    const w = world();
    w.run('p1', 'b1', 1, { 'unit-and-conformance (run)': vitest(X) });
    const r = w.run('p1b', 'b1', 5, { 'unit-and-conformance (run)': vitest(X) });
    const c = await go(w, r);
    expect(c.occurrences).toEqual([]);
    expect(c.rows).toEqual([
      expect.objectContaining({ run: r, what: X, outcome: expect.stringMatching(/^not filed: /) }),
    ]);
  });

  it('judges each failing id of one job alone: a PR-caused id beside a flaky one stays unfiled', async () => {
    const w = world();
    const mine = 'packages/a/tests/x.test.ts > suite > broken by this PR';
    w.run('m0', 'main', 1, { 'unit-and-conformance (run)': vitest(X) }, { event: 'push' });
    const r = w.run('p1', 'b1', 5, { 'unit-and-conformance (run)': vitest(X, mine) });
    const c = await go(w, r);
    expect(c.occurrences.map((o: { sig: string }) => o.sig)).toEqual([`test:${X}`]);
    expect(c.rows.find((x: { what: string }) => x.what === mine).outcome).toMatch(/^not filed/);
  });

  it('one signature per test id whatever shard or project ran it', async () => {
    const w = world();
    const y = 'tests/browser-unit/y.spec.ts';
    w.run('p2', 'b2', 1, { 'browser-unit-chromium (2/5)': pw(y, 'boots') });
    const r = w.run('q1', QUEUE, 5, { 'browser-unit-chromium (4/5)': pw(y, 'boots') }, mg);
    const c = await go(w, r, true);
    expect(new Set(c.occurrences.map((o: { sig: string }) => o.sig))).toEqual(
      new Set([`test:${y} > boots`]),
    );
    expect(c.occurrences).toHaveLength(2);
    expect(c.occurrences[0].assertion).toBe('Error: boom');
  });

  it('a red with its log gone or no failing id is filed unclassified, by reason and lane', async () => {
    const w = world();
    const r = w.run('p1', 'b1', 5, {
      'unit-and-conformance (run)': null,
      'no-coi-chromium (1/2)': 'Error: worker crashed\n',
    });
    const c = await go(w, r);
    expect(c.occurrences.map((o: { sig: string }) => o.sig).sort()).toEqual([
      'unclassified:log-gone:node:run',
      'unclassified:no-id:no-coi-chromium',
    ]);
  });

  it("a fork's run is neither evidence nor filed, and is listed", async () => {
    const w = world();
    const f = w.run('f1', 'b9', 1, { 'unit-and-conformance (run)': vitest(X) }, { repo: 'x/r' });
    const r = w.run('p1', 'b1', 5, { 'unit-and-conformance (run)': vitest(X) });
    // a fork names its own jobs: its logs are never read (no quota a fork can spend)
    const read: number[] = [];
    const log = w.source.log;
    w.source.log = async (j: number) => {
      read.push(j);
      return log(j);
    };
    const c = await go(w, r, true);
    expect(read).toHaveLength(1);
    expect(c.occurrences).toEqual([]);
    expect(c.rows.find((x: { run: number }) => x.run === f).outcome).toMatch(/fork/);
    expect(c.rows.find((x: { run: number }) => x.run === r).outcome).toMatch(/^not filed/);
  });

  it('a red job no lane rule names is listed, never dropped', async () => {
    const w = world();
    const r = w.run('p1', 'b1', 5, {}, { extra: ['perf-bench (prod)'] });
    const c = await go(w, r);
    expect(c.rows).toEqual([
      expect.objectContaining({
        job: 'perf-bench (prod)',
        outcome: expect.stringMatching(/no lane rule/),
      }),
    ]);
  });

  it('a timed-out job no lane rule names (cancelled, gate ran red) is listed, never dropped', async () => {
    const w = world();
    const r = w.run('p1', 'b1', 5, {}, { extra: ['perf-bench (prod)'], conclusion: 'cancelled' });
    const c = await go(w, r);
    expect(c.rows).toEqual([
      expect.objectContaining({
        job: 'perf-bench (prod)',
        outcome: expect.stringMatching(/no lane rule/),
      }),
    ]);
  });

  // Merge queue (ADR-0588): the candidate's run is gating; its red reaches the sentry like a PR's.
  it("files a merge-queue red also seen on a tree without the candidate's diff", async () => {
    const w = world();
    w.run('p2', 'b2', 1, { 'unit-and-conformance (run)': vitest(X) });
    const r = w.run(
      'q1',
      QUEUE,
      5,
      { 'browser-unit-chromium (3)': vitest(X) },
      { event: 'merge_group' },
    );
    const c = await go(w, r);
    expect(c.occurrences).toEqual([
      expect.objectContaining({ sig: `test:${X}`, run: r, event: 'merge_group', branch: QUEUE }),
    ]);
  });

  // A push to main runs the browser lanes its candidate left to a probe (ADR-0588 correction
  // 2026-12-28): no PR is ejected by its red, so the first one is filed.
  it('files the first red of a test on a push to main, whatever other tree shows it', async () => {
    const w = world();
    w.mainMoved('q1', 4, ['m0', 'p1']);
    const r = w.run('q1', 'main', 5, { 'browser-unit-chromium (3)': vitest(X) }, { event: 'push' });
    const c = await go(w, r);
    expect(c.occurrences).toEqual([
      expect.objectContaining({ sig: `test:${X}`, title: `main red: ${X}`, run: r, event: 'push' }),
    ]);
    expect(c.rows.map((x: { outcome: string }) => x.outcome)).toEqual([
      expect.stringMatching(/^filed: red on main/),
    ]);
  });

  it('files a red on main under its test id when the same id is red on a commit gone from the API', async () => {
    const w = world();
    const { compare } = w.source;
    w.source.compare = (async (a: string, b: string) =>
      a === 'p2' || b === 'p2' ? null : compare(a, b)) as typeof compare;
    w.run('p2', 'b2', 1, unit(X));
    const r = w.run('m0', 'main', 5, { 'no-coi-chromium (1)': vitest(X) }, { event: 'push' });
    const c = await go(w, r);
    expect(c.occurrences.map((o: { title: string }) => o.title)).toEqual([`main red: ${X}`]);
  });

  it('one issue per test: a red on main joins the open one its queue red opened, and the reverse', async () => {
    const w = world();
    w.run('p2', 'b2', 1, unit(X));
    const q = w.run('q1', QUEUE, 3, unit(X), mg);
    const o = { repo: REPO, to: TO, all: true, dry: false, serverUrl: 'https://h' };
    const { all, store } = issues();
    await sentryRun(w.source, store, { ...o, runId: q });
    const push = w.run('m0', 'main', 5, unit(X), { event: 'push' });
    await sentryRun(w.source, store, { ...o, runId: push });
    expect(all.map((i) => i.title)).toEqual([`flake: ${X}`]);
    expect(stateOf(all[0]?.body).seen).toHaveLength(3);

    const w2 = world();
    const first = w2.run('m0', 'main', 1, unit(X), { event: 'push' });
    const second = issues();
    await sentryRun(w2.source, second.store, { ...o, runId: first });
    const later = w2.run('q1', QUEUE, 5, unit(X), mg);
    await sentryRun(w2.source, second.store, { ...o, runId: later });
    expect(second.all.map((i) => i.title)).toEqual([`main red: ${X}`]);
    expect(stateOf(second.all[0]?.body).seen).toHaveLength(2);
  });

  it("never files a merge-queue red seen only on its own PR's runs (PR-caused, the PR's tree)", async () => {
    const w = world();
    const pr = w.run('p1', 'b1', 1, { 'unit-and-conformance (run)': vitest(X) });
    const r = w.run(
      'q1',
      QUEUE,
      5,
      { 'unit-and-conformance (run)': vitest(X) },
      { event: 'merge_group' },
    );
    const c = await go(w, r, true);
    expect(c.occurrences).toEqual([]);
    for (const run of [pr, r])
      expect(c.rows.find((x: { run: number }) => x.run === run).outcome).toMatch(/^not filed/);
  });

  // Build concurrency > 1 (ADR-0588 correction 2026-12-19b): q6 = main + PR 5 + PR 6.
  const BEHIND = 'gh-readonly-queue/main/pr-6-q1';
  it('never files a red of a candidate and of the one built on it: the break may be the one ahead', async () => {
    const w = world();
    const ahead = w.run(
      'q1',
      QUEUE,
      5,
      { 'browser-unit-chromium (3)': vitest(X) },
      { event: 'merge_group' },
    );
    const behind = w.run(
      'q6',
      BEHIND,
      5,
      { 'browser-unit-chromium (3)': vitest(X) },
      { event: 'merge_group' },
    );
    const c = await go(w, behind, true);
    expect(c.occurrences).toEqual([]);
    for (const run of [ahead, behind])
      expect(c.rows.find((x: { run: number }) => x.run === run).outcome, String(run)).toMatch(
        /^not filed/,
      );
  });

  it('files a red of a candidate built on another once a tree without either diff shows it', async () => {
    const w = world();
    w.run('p2', 'b2', 1, { 'unit-and-conformance (run)': vitest(X) });
    const behind = w.run(
      'q6',
      BEHIND,
      5,
      { 'browser-unit-chromium (3)': vitest(X) },
      { event: 'merge_group' },
    );
    const c = await go(w, behind);
    expect(c.occurrences).toEqual([
      expect.objectContaining({
        sig: `test:${X}`,
        run: behind,
        event: 'merge_group',
        branch: BEHIND,
      }),
    ]);
  });

  const red = { 'browser-unit-chromium (3)': vitest(X) };
  const on = (pr: number, base: string) => `gh-readonly-queue/main/pr-${pr}-${base}`;

  it("never files a break of the PR ahead off the stack built on it: the stack carries that PR's change", async () => {
    const w = world();
    w.mainMoved('m1', 0.5);
    // PR 5 breaks X: its candidate, the two built on it, its re-queue at the same head and its
    // rebased PR run are all red; no tree without PR 5's change is
    const ahead = w.run('k1', on(5, 'm1'), 5, red, mg);
    const behind = w.run('k6', on(6, 'k1'), 5, red, mg);
    const third = w.run('k8', on(8, 'k6'), 5, red, mg);
    const again = w.run('k1r', on(5, 'm1'), 7, red, mg);
    const rebased = w.run('p1c', 'b1', 8, { 'unit-and-conformance (run)': vitest(X) });
    for (const stacked of ['k6', 'k8']) w.mergeBases.set(`k1r|${stacked}`, 'm1');
    const c = await go(w, again, true);
    expect(c.occurrences).toEqual([]);
    notFiled(c, [ahead, behind, third, again, rebased]);
  });

  it('never files a break of a PR in the middle of a stack off the candidate behind it', async () => {
    const w = world();
    w.mainMoved('m1', 0.5);
    // PR 5's candidate red on its own; PR 6 (b6) on it breaks X; PR 8's on PR 6's, and PR 6
    // queued again on main, are red on X
    const other = 'packages/a/tests/x.test.ts > suite > broken by PR 5';
    const root = w.run('k1', on(5, 'm1'), 5, { 'browser-unit-chromium (3)': vitest(other) }, mg);
    const middle = w.run('k6', on(6, 'k1'), 5, red, mg);
    const behind = w.run('k8', on(8, 'k6'), 5, red, mg);
    const again = w.run('k6r', on(6, 'm1'), 7, red, mg);
    w.mergeBases.set('k6r|k8', 'm1');
    const c = await go(w, again, true);
    expect(c.occurrences).toEqual([]);
    notFiled(c, [root, middle, behind, again]);
  });

  it("never files the PR ahead's break off a branch standing on that PR's head, the candidate ahead out of the window: its commits stay the candidate's own", async () => {
    const w = world();
    // q1 (PR 5's candidate) is not among the runs and never landed: q6's base stays main's tip
    const behind = w.run('q6', BEHIND, 5, red, mg);
    const onHead = w.run('p9', 'b9', 6, { 'unit-and-conformance (run)': vitest(X) });
    const c = await go(w, behind, true);
    expect(c.occurrences).toEqual([]);
    notFiled(c, [behind, onHead]);
  });

  it('files a flake on a candidate built on one that landed: that change is main’s by then', async () => {
    const w = world();
    // PR 5's candidate q1 passed and is main's tip at t(6); PR 6's on it, then PR 7's, red on X
    w.mainMoved('q1', 6, ['m0', 'p1']);
    const behind = w.run('q6', BEHIND, 5, red, mg);
    const later = w.run('q7', on(7, 'q1'), 8, red, mg);
    const c = await go(w, later, true);
    expect(c.occurrences.map((o: { run: number }) => o.run).sort()).toEqual([behind, later]);
  });

  it('files a flake two candidates behind one that landed: the base is where the stack meets main', async () => {
    const w = world();
    w.mainMoved('q1', 6, ['m0', 'p1']);
    // PR 6's candidate on q1 red on its own break; PR 8's on it red on the flake, as PR 7's later
    const own = 'packages/a/tests/x.test.ts > suite > broken by PR 6';
    const middle = w.run('q6', BEHIND, 5, { 'browser-unit-chromium (3)': vitest(own) }, mg);
    const behind = w.run('q8', on(8, 'q6'), 5, red, mg);
    const later = w.run('q7', on(7, 'q1'), 8, red, mg);
    const c = await go(w, later, true);
    expect(c.occurrences.map((o: { run: number }) => o.run).sort()).toEqual([behind, later]);
    notFiled(c, [middle]);
  });

  it("never files a PR's own red across a rebase and a re-queue, its PR closed since", async () => {
    const w = world();
    // PR 5 (b1): red on its PR run, on its candidate, and on its rebased re-candidate
    const pr = w.run('p1', 'b1', 1, { 'unit-and-conformance (run)': vitest(X) });
    const q1 = w.run(
      'q1',
      QUEUE,
      5,
      { 'unit-and-conformance (run)': vitest(X) },
      { event: 'merge_group' },
    );
    const q2 = w.run(
      'q2',
      'gh-readonly-queue/main/pr-5-m1',
      9,
      { 'unit-and-conformance (run)': vitest(X) },
      { event: 'merge_group' },
    );
    const c = await go(w, q2, true);
    expect(c.occurrences).toEqual([]);
    for (const run of [pr, q1, q2])
      expect(c.rows.find((x: { run: number }) => x.run === run).outcome, String(run)).toMatch(
        /^not filed/,
      );
  });

  it('a run it cannot read is incomplete data (the sentry run goes red), never an empty filing', async () => {
    const w = world();
    await expect(go(w, 999)).rejects.toBeInstanceOf(IncompleteDataError);
  });
});

// Two PRs breaking one test are each other's tree without the diff (goal I2 clause 2): 130 issues
// from two PRs renaming one class, 2026-12-24. A test id is filed once a queue candidate or a push
// reds it, or while its issue is open.
describe('flake-sentry: a test id red on PR runs only', () => {
  const outcome = (c: { rows: Array<{ run: number; outcome: string }> }, run: number) =>
    c.rows.find((x) => x.run === run)?.outcome;

  it('is not filed off another PR breaking it too, and its row names the other runs', async () => {
    const w = world();
    const b2 = w.run('p2', 'b2', 1, unit(X));
    const b3 = w.run('p3', 'b3', 2, unit(X));
    const b1 = w.run('p1', 'b1', 5, unit(X));
    const c = await go(w, b1, true);
    expect(c.occurrences).toEqual([]);
    expect(outcome(c, b1)).toBe(
      `not filed: red on PR runs only (no queue candidate or push red, no full run with this one red test in the window, no open issue); also red on run ${b2} (pull_request · b2), run ${b3} (pull_request · b3)`,
    );
    expect(outcome(c, b2)).toMatch(new RegExp(`^not filed: red on PR runs only .*run ${b1} `));
  });

  it("is filed, every PR red with it, once another PR's queue candidate reds it", async () => {
    const w = world();
    const b2 = w.run('p2', 'b2', 1, unit(X));
    const q = w.run('q1', QUEUE, 3, { 'browser-unit-chromium (3)': vitest(X) }, mg);
    const b3 = w.run('p3', 'b3', 5, unit(X));
    // the queue red is window evidence even when the run asked for is a PR's
    const one = await go(w, b3);
    expect(one.occurrences.map((o: { run: number }) => o.run)).toEqual([b3]);
    const c = await go(w, b3, true);
    expect(c.occurrences.map((o: { run: number }) => o.run).sort()).toEqual([b2, q, b3]);
  });

  it("is filed off a candidate's first sighting: the candidate's red is no-reexec, the later PR red proven by it", async () => {
    const w = world();
    // PR 5's candidate q1 reds X first, then lands; a PR cut from it reds X again
    w.mainMoved('q1', 4, ['m0', 'p1']);
    const q = w.run('q1', QUEUE, 3, { 'browser-unit-chromium (3)': vitest(X) }, mg);
    const later = w.run('p10', 'b10', 6, unit(X));
    const c = await go(w, later, true);
    expect(c.occurrences.map((o: { run: number }) => o.run)).toEqual([later]);
    expect(outcome(c, q)).toMatch(/^not filed: red only on trees carrying this diff/);
  });

  // A ready PR's full run stands where the candidate did (ADR-0588 correction 2026-12-28b): no
  // candidate runs a browser lane, so a flake seen on PR runs alone would hold each of them.
  const browser = (...ids: string[]) => ({ 'browser-unit-chromium (3)': vitest(...ids) });
  it("is filed once it is the whole red of a ready PR's full run and red on another tree", async () => {
    const w = world();
    const b2 = w.run('p2', 'b2', 1, browser(X));
    const b1 = w.run('p1', 'b1', 5, browser(X));
    const c = await go(w, b1, true);
    expect(c.occurrences.map((o: { run: number }) => o.run).sort()).toEqual([b2, b1]);
    // alone in the window it stays its PR's
    const one = world();
    const own = one.run('p1', 'b1', 5, browser(X));
    expect((await go(one, own, true)).occurrences).toEqual([]);
  });

  // 2026-12-24: 130 issues, one red job with 130 ids in a run cancelled before its gate
  it('is not filed off full runs red on more than one test, or cut before their gate', async () => {
    const other = 'tests/a.spec.ts > other';
    const twoJobs = { ...browser(X), 'browser-unit-chromium (4)': vitest(other) };
    for (const [what, reds, cut] of [
      ['two red jobs', twoJobs, false],
      ['two ids in one job', browser(X, other), false],
      ['a second red job with no id', { ...browser(X), 'e2e-deploy': 'crashed' }, false],
      ['cancelled before its gate', browser(X), true],
    ] as const) {
      const w = world();
      const runs = [w.run('p2', 'b2', 1, reds), w.run('p1', 'b1', 5, reds)];
      if (cut)
        for (const r of runs)
          for (const j of w.jobs.get(r) ?? []) if (j.name === 'CI gate') j.conclusion = 'cancelled';
      const c = await go(w, runs[1] as number, true);
      expect(
        c.occurrences.filter((o: { sig: string }) => o.sig.startsWith('test:')),
        what,
      ).toEqual([]);
      expect(outcome(c, runs[1] as number), what).toMatch(/^not filed: red on PR runs only/);
    }
  });

  it('is not filed off a PR-caused queue red that no other tree shows', async () => {
    const w = world();
    // PR 5's own break: its PR run and its candidate; nothing else is red on X
    const pr = w.run('p1', 'b1', 1, unit(X));
    const q = w.run('q1', QUEUE, 3, unit(X), mg);
    const c = await go(w, q, true);
    expect(c.occurrences).toEqual([]);
    notFiled(c, [pr, q]);
  });

  it("is not filed off a probe's red: a probe runs a PR head", async () => {
    const w = world();
    const probe = w.run(
      'p3',
      'b3',
      1,
      { 'browser-unit-chromium (3)': vitest(X) },
      { event: 'workflow_dispatch' },
    );
    w.run('p2', 'b2', 2, unit(X));
    const b1 = w.run('p1', 'b1', 5, unit(X));
    const c = await go(w, b1, true);
    expect(c.occurrences).toEqual([]);
    expect(outcome(c, b1)).toContain(`run ${probe} (workflow_dispatch · b3)`);
  });

  it('is counted while its issue is open, never while it is closed (one sentry run, as the workflow runs it)', async () => {
    const w = world();
    const Z = 'packages/a/tests/x.test.ts > suite > closed since';
    const api = issues();
    const sentry = (runId: number, to: string) =>
      sentryRun(w.source, api.store, {
        ...{ repo: REPO, to, runId, all: true, dry: false, serverUrl: 'https://git.test' },
      });
    // a day earlier a queue red filed both ids; it is out of the window now, the issues stay
    const pr = w.run('p2', 'b2', -13, unit(X, Z));
    const q = w.run('q1', QUEUE, -12, unit(X, Z), mg);
    await sentry(q, new Date(Date.parse(TO) - 864e5).toISOString().replace('.000Z', 'Z'));
    const [z, x] = api.all as Array<{
      title: string;
      body: string;
      state: string;
      closed_at: string | null;
    }>;
    expect([z?.title, x?.title]).toEqual([`flake: ${Z}`, `flake: ${X}`]);
    [z.state, z.closed_at] = ['closed', t(2)];
    const b3 = w.run('p3', 'b3', 3, unit(X, Z));
    const b1 = w.run('p1', 'b1', 5, unit(X, Z));
    const { c } = await sentry(b1, TO);
    expect(stateOf(x.body).latest.map((o: { run: number }) => o.run)).toEqual([pr, q, b3, b1]);
    // the closed one only re-counts its 7 days (0 now): no PR red recorded
    expect(stateOf(z.body).latest.map((o: { run: number }) => o.run)).toEqual([pr, q]);
    expect(
      c.rows.find((r: { run: number; what: string }) => r.run === b1 && r.what === Z).outcome,
    ).toMatch(/^not filed: red on PR runs only/);
  });
});

describe('flake-sentry: who changed the test file before it was first seen', () => {
  it('names the PRs of main commits touching the one path the id resolves to', async () => {
    const w = world();
    const by = introducer(w.source, 'm0');
    expect(await by(X, t(10))).toEqual({ path: 'packages/a/tests/x.test.ts', prs: [41, 42] });
    expect(await by('parity:fs/c.case.ts', t(10))).toEqual({
      path: 'tools/node-parity-runner/cases/fs/c.case.ts',
      prs: [],
    });
  });

  it('an ambiguous or unknown file is not resolved, never guessed', async () => {
    const by = introducer(world().source, 'm0');
    expect(await by('twin.test.ts > a', t(10))).toEqual({
      why: '2 paths of main end with twin.test.ts',
    });
    expect(await by('gone.test.ts > a', t(10))).toEqual({
      why: '0 paths of main end with gone.test.ts',
    });
  });
});

describe("flake-sentry: a red nightly job (main's tree: no ancestry, every red filed)", () => {
  const Y = 'tests/browser-unit/y.spec.ts';

  it('a test red on consecutive nights bumps its one open issue, never a second', async () => {
    const w = world();
    const api = issues();
    const file = async (runId: number, all: boolean) =>
      fileOccurrences((await go(w, runId, all)).occurrences, api.store, {
        ...{ now: TO, serverUrl: 'https://git.test', repo: REPO },
        introducedBy: introducer(w.source, 'm0'),
      });
    const n1 = w.nightly(
      1,
      { 'e2e-chromium (1/2)': 'failure' },
      { 'e2e-chromium (1/2)': pw(Y, 'boots') },
    );
    await file(n1, false);
    expect(api.all.map((i) => i.title)).toEqual([`nightly red: ${Y} > boots`]);
    const n2 = w.nightly(
      25,
      { 'e2e-chromium (2/2)': 'failure' },
      { 'e2e-chromium (2/2)': pw(Y, 'boots') },
    );
    await file(n2, true);
    expect(api.all).toHaveLength(1);
    const s = stateOf(api.all[0]?.body);
    expect([s.sig, s.count, s.latest.map((o: { run: number }) => o.run)]).toEqual([
      `nightly:${Y} > boots`,
      2,
      [n1, n2],
    ]);
    expect(s.latest[0]).toEqual(
      expect.objectContaining({ event: 'schedule', branch: 'main', assertion: 'Error: boom' }),
    );
    expect(s.introduced).toEqual({ path: Y, prs: [] });
    expect(api.comments).toEqual([1]);
  });

  it('a nightly job that dies with no failing test id files one issue naming the job', async () => {
    const w = world();
    const r = w.nightly(
      5,
      {
        'no-coi-chromium (1/2)': 'failure', // registry outage before any test
        'isolate-host-edges': 'failure', // no Playwright job: no test id
        'browser-unit-chromium (3/5)': 'cancelled', // timed out on its runner
        'e2e-chromium (2/2)': 'failure', // log gone
        'e2e-chromium (1/2)': 'success',
      },
      {
        'no-coi-chromium (1/2)': 'npm ERR! 503 Service Unavailable\n',
        'isolate-host-edges': 'memoryLimitMb floor moved past its tolerance\n',
        'browser-unit-chromium (3/5)': '',
        'e2e-chromium (2/2)': null,
      },
    );
    const c = await go(w, r);
    expect(
      c.occurrences.map((o: { sig: string; title: string }) => [o.sig, o.title]).sort(),
    ).toEqual([
      [
        'nightly:job:browser-unit-chromium',
        'nightly red: job browser-unit-chromium (no failing test id)',
      ],
      ['nightly:job:e2e-chromium', 'nightly red: job e2e-chromium (no failing test id)'],
      [
        'nightly:job:isolate-host-edges',
        'nightly red: job isolate-host-edges (no failing test id)',
      ],
      ['nightly:job:no-coi-chromium', 'nightly red: job no-coi-chromium (no failing test id)'],
    ]);
    expect(c.rows).toHaveLength(4);
  });

  it('a test red during a registry outage is the outage (one job issue); a red outside it is itself', async () => {
    // the lane reporter's real output: one upstream event while `boots` ran
    const log = join(mkdtempSync(join(tmpdir(), 'sentry-outage-')), 'events.jsonl');
    const printed: string[] = [];
    const error = console.error;
    console.error = (line: string) => printed.push(line);
    try {
      const previous = process.env.RIFTY_REGISTRY_REFUSALS;
      process.env.RIFTY_REGISTRY_REFUSALS = log;
      const reporter = new RegistryLaneReporter();
      if (previous === undefined) Reflect.deleteProperty(process.env, 'RIFTY_REGISTRY_REFUSALS');
      else process.env.RIFTY_REGISTRY_REFUSALS = previous;
      // a tagged test (`{ tag }`): titlePath carries no tag, Playwright's summary appends it
      reporter.onTestBegin({ titlePath: () => ['', 'chromium', 'y.spec.ts', 'grp', 'boots'] });
      writeFileSync(
        log,
        `${JSON.stringify({ kind: 'upstream', key: 'GET /kleur', message: 'registry upstream answered 503 for GET /kleur' })}\n`,
      );
      reporter.onEnd();
    } finally {
      console.error = error;
    }
    const block = printed.map((p) => p.replace(/^/gm, '2026-12-05T22:30:00.0000000Z ')).join('\n');
    const summary = (titles: string[]) =>
      `  ${titles.length} failed\n${titles.map((t) => `    [chromium] › ${Y}:3:1 › ${t} \n`).join('')}\n`;
    const filed = async (titles: string[]) => {
      const w = world();
      const job = 'browser-unit-chromium (2/6)';
      const r = w.nightly(5, { [job]: 'failure' }, { [job]: `${summary(titles)}${block}\n` });
      return (await go(w, r)).occurrences.map(
        (o: { sig: string; title: string; assertion: string | null }) => [
          o.sig,
          o.title,
          o.assertion,
        ],
      );
    };
    const outage = [
      'nightly:job:browser-unit-chromium:registry-outage',
      'nightly red: job browser-unit-chromium: registry outage',
      'registry upstream answered 503 for GET /kleur',
    ];
    const regresses = [`nightly:${Y} > regresses`, `nightly red: ${Y} > regresses`, null];
    const boots = 'grp › boots @registry-nightly';
    expect(await filed([boots])).toEqual([outage]);
    expect(await filed([boots, 'regresses'])).toEqual([regresses, outage]);
    // the client's retry saved `boots`: the outage reds nothing, `regresses` is itself
    expect(await filed(['regresses'])).toEqual([regresses]);
  });

  it('a green nightly files nothing', async () => {
    const w = world();
    const r = w.nightly(5, { 'isolate-host-edges': 'success', 'e2e-chromium (1/2)': 'success' });
    const c = await go(w, r, true);
    expect([c.occurrences, c.rows]).toEqual([[], []]);
  });

  it('a nightly red is no evidence for a PR red: the PR-only id stays unfiled', async () => {
    const w = world();
    w.nightly(
      1,
      { 'unit-and-conformance (run)': 'failure' },
      { 'unit-and-conformance (run)': vitest(X) },
    );
    const r = w.run('p1', 'b1', 5, { 'unit-and-conformance (run)': vitest(X) });
    const c = await go(w, r);
    expect(c.occurrences).toEqual([]);
    expect(c.rows).toEqual([
      expect.objectContaining({ run: r, what: X, outcome: expect.stringMatching(/^not filed: /) }),
    ]);
    // the reconcile pass files the nightly's red under its own signature
    const all = await go(w, r, true);
    expect(all.occurrences.map((o: { sig: string }) => o.sig)).toEqual([`nightly:${X}`]);
  });
});
