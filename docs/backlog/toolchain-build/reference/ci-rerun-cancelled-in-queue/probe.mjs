// node <this>, from the root of a checkout: the I5 audit (`reRolls` of tools/ci/src/audit.mjs over `loadModel` of
// model.mjs) over three made histories of one PR run: attempt 1 with one red test job, a `ci:rerun` journal marker on
// it, attempt 2 re-running only that job. GitHub is not asked; the job records are made here, in the shape its API
// gives (a job cancelled before a runner took it: `runner_name` null, `started_at` set — `real-queued-cancel.json`).
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (name) => import(pathToFileURL(resolve('tools/ci/src', name)).href);
const { loadModel } = await load('model.mjs');
const { reRolls } = await load('audit.mjs');

const at = (min) =>
  new Date(Date.parse('2026-12-01T00:00:00Z') + min * 60_000).toISOString().replace('.000Z', 'Z');
const TEST = 'unit-and-conformance (run, 1, 2)';
const GATE = 'CI draft gate';
let id = 1000;
const job = (name, start, minutes, conclusion, attempt, runner = true) => ({
  id: id++,
  name,
  run_attempt: attempt,
  status: 'completed',
  conclusion,
  created_at: at(start),
  started_at: at(runner ? start : start + minutes),
  completed_at: at(start + minutes),
  runner_name: runner ? 'GitHub Actions 1' : null,
});

function history(second) {
  id = 1000;
  const first = [
    job('Change scope', 10, 1, 'success', 1),
    job('lint-and-typecheck', 11, 5, 'success', 1),
    job(TEST, 11, 30, 'failure', 1),
    job(GATE, 42, 1, 'failure', 1),
  ];
  // attempt 2: GitHub copies the untouched jobs with their times; the gate runs again.
  const copied = first
    .filter((j) => j.name !== TEST && j.name !== GATE)
    .map((j) => ({ ...j, id: id++, run_attempt: 2 }));
  const rerun = second(50);
  const gate = job(
    GATE,
    56,
    rerun.conclusion === 'cancelled' ? 0 : 1,
    rerun.conclusion === 'success' ? 'success' : rerun.conclusion,
    2,
    rerun.conclusion !== 'cancelled',
  );
  const run = {
    id: 1,
    workflow: 'CI',
    event: 'pull_request',
    head_sha: 'p1',
    head_branch: 'b',
    created_at: at(10),
    run_attempt: 2,
    run_started_at: at(10),
    status: 'completed',
    conclusion: 'x',
  };
  // a push run with the CI gate makes the workflow a gating one
  const main = {
    id: 999,
    workflow: 'CI',
    event: 'push',
    head_sha: 'm',
    head_branch: 'main',
    created_at: at(1),
    run_attempt: 1,
    run_started_at: at(1),
    status: 'completed',
    conclusion: 'success',
  };
  const jobs = new Map([
    [1, [...first, ...copied, rerun, gate]],
    [999, [job('CI gate', 1, 1, 'success', 1)]],
  ]);
  const marker = {
    pr: 1,
    run: 1,
    job: first.find((j) => j.name === TEST).id,
    void: false,
  };
  return { runs: [run, main], jobs, journal: [marker], rerun };
}

const cases = {
  'attempt 2 green on a runner': (s) => job(TEST, s, 30, 'success', 2),
  'attempt 2 cancelled on its runner (after 5 min)': (s) => job(TEST, s, 5, 'cancelled', 2),
  'attempt 2 cancelled while queued (no runner)': (s) => job(TEST, s, 5, 'cancelled', 2, false),
};
for (const [name, second] of Object.entries(cases)) {
  const h = history(second);
  const source = {
    runs: async () => h.runs,
    jobs: async (r) => h.jobs.get(r.id) ?? null,
  };
  const model = await loadModel(source, at(0), at(1440));
  const x = model.runs.find((r) => r.id === 1).jobs.find((j) => j.id === h.rerun.id);
  const { signals, journaled } = reRolls(model, h.journal);
  console.log(
    `${name}: the re-run job test ${x.test}, runner ${h.rerun.runner_name ?? 'none'} | re-roll signals: ${signals.map((s) => s.where).join(', ') || 'none'} | journaled: ${journaled.join(', ') || 'none'}`,
  );
}
