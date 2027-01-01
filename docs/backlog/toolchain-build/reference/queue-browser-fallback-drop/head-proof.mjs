// `headProof` as shipped, over synthetic run records (the GitHub API is the external boundary):
// which run a queue candidate's browser lanes rest on. `node <this file>` from any directory.
const root = new URL('../../../../../', import.meta.url);
const { headProof } = await import(new URL('tools/checks/ci-change-scope.mjs', root).href);
const { PROBE_EVENT, PROBE_GATE, QUEUE_PROOF_JOBS } = await import(
  new URL('tools/checks/ci-gate.mjs', root).href
);
const { readFileSync } = await import('node:fs');

const path = '.github/workflows/ci.yml';
const head = 'h'.repeat(40);
const browser = (c) => QUEUE_PROOF_JOBS.browser.map((name) => ({ name, conclusion: c }));
const jobs = {
  7: [{ name: 'CI gate', conclusion: 'success' }, ...browser('success')],
  8: [{ name: 'CI gate', conclusion: 'success' }, ...browser('skipped')],
  9: [{ name: PROBE_GATE, conclusion: 'failure' }, ...browser('failure')],
};
// `pull_requests` carries the PR's base; newest run first, as the runs API lists them
const pr = (id, base) => ({
  id,
  event: 'pull_request',
  head_sha: head,
  path,
  run_attempt: 1,
  pull_requests: [{ base: { ref: base } }],
});
const probe = { id: 9, event: PROBE_EVENT, head_sha: head, path, run_attempt: 1 };
const cases = [
  ['ready run, base main', [pr(7, 'main')]],
  ['ready run, base t3/stack-base', [pr(7, 't3/stack-base')]],
  ['docs-only against t3/stack-base (lanes skipped)', [pr(8, 't3/stack-base')]],
  ['red probe after the ready run on t3/stack-base', [probe, pr(7, 't3/stack-base')]],
];
for (const [label, runs] of cases) {
  const { run, why } = await headProof(runs, async (id) => jobs[id], head, path);
  const verdict = run
    ? `browser lanes skipped on run ${run}`
    : `browser lanes run (${why.join('; ')})`;
  console.log(`${label.padEnd(48)} -> ${verdict}`);
}
const ci = readFileSync(new URL(path, root), 'utf8');
console.log('ci.yml pull_request types:', ci.match(/pull_request:\n\s+types: (.*)/)[1]);
