// PRs merged in a month that were retargeted onto `main`, by hand or by GitHub (a deleted base
// branch): whether the old base had landed before the retarget, whether a PR run followed it at the
// merged head, whether a PR run before it had the browser lanes green (the condition), what the
// queue candidate did with its own; then the same over the PRs merged since the condition became
// possible. The item quotes these lines. Read-only `gh api`, 8 at a time. `node <this file> [YYYY-MM]`
// (default 2026-12), about a minute.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const REPO = 'rifty-labs/rifty';
const R = `repos/${REPO}`;
const month = process.argv[2] ?? '2026-12';
/** The PR that brought `headProof`: no case of the condition before it landed. */
const MECHANISM = 1943;
const BROWSER = [
  'e2e-chromium',
  'e2e-deploy',
  'browser-unit-chromium',
  'no-coi-chromium',
  'browser-floor-chromium',
];
const exec = promisify(execFile);
const gh = async (...a) =>
  JSON.parse((await exec('gh', ['api', ...a], { encoding: 'utf8', maxBuffer: 1 << 26 })).stdout);
/** `f` over `xs`, 8 at a time, results in order. */
const pool = async (xs, f) => {
  const out = [];
  let next = 0;
  const worker = async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await f(xs[i]);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
};
const Q = `query($q:String!,$c:String){search(query:$q,type:ISSUE,first:50,after:$c){
  pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number mergedAt baseRefName
  timelineItems(first:100,itemTypes:[BASE_REF_CHANGED_EVENT,AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT]){
  pageInfo{hasNextPage} nodes{
  ... on BaseRefChangedEvent{createdAt from:previousRefName to:currentRefName}
  ... on AutomaticBaseChangeSucceededEvent{createdAt from:oldBase to:newBase auto:__typename}}}}}}}`;

const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
const mergedOn = async (d) => {
  const q = `repo:${REPO} is:pr is:merged merged:${month}-${String(d).padStart(2, '0')}`;
  const prs = [];
  let c = null;
  do {
    const args = ['-f', `q=${q}`, ...(c ? ['-f', `c=${c}`] : []), '-f', `query=${Q}`];
    const s = (await gh('graphql', ...args)).data.search;
    prs.push(...s.nodes);
    c = s.pageInfo.hasNextPage ? s.pageInfo.endCursor : null;
  } while (c);
  return prs;
};
const merged = (
  await pool(
    Array.from({ length: days }, (_, i) => i + 1),
    mergedOn,
  )
).flat();
if (merged.some((p) => p.timelineItems.pageInfo.hasNextPage)) throw new Error('timeline cut');
const changed = merged.filter((p) => p.timelineItems.nodes.length > 0);
const onMain = changed.filter(
  (p) => p.baseRefName === 'main' && p.timelineItems.nodes.at(-1).to === 'main',
);
const auto = onMain.filter((p) => p.timelineItems.nodes.at(-1).auto).length;
console.log(
  `merged ${merged.length}, base changed ${changed.length}, retargeted onto main ${onMain.length} (${auto} by GitHub)`,
);

/** When the branch first landed on `main`. */
const landedAt = async (ref) => {
  const l = await gh(`${R}/pulls?state=closed&head=${REPO.split('/')[0]}:${ref}&per_page=100`);
  const at = l.filter((p) => p.merged_at && p.base.ref === 'main').map((p) => p.merged_at);
  return at.sort()[0] ?? null;
};
const browserOf = async (id) => {
  const r = await gh(`${R}/actions/runs/${id}/jobs?per_page=100`);
  if (r.total_count > r.jobs.length) throw new Error(`run ${id}: jobs cut`);
  const jobs = r.jobs.filter((j) =>
    BROWSER.some((n) => j.name === n || j.name.startsWith(`${n} (`)),
  );
  return [...new Set(jobs.map((j) => j.conclusion))].sort().join('/') || 'none';
};
const runsAt = async (sha, event) =>
  (await gh(`${R}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=${event}&per_page=100`))
    .workflow_runs;
const rows = await pool(onMain, async (p) => {
  const rt = p.timelineItems.nodes.at(-1);
  const pr = await gh(`${R}/pulls/${p.number}`);
  const runs = await runsAt(pr.head.sha, 'pull_request');
  const before = runs.filter((r) => r.created_at < rt.createdAt);
  const lanes = await Promise.all(before.map((r) => browserOf(r.id)));
  const base = await landedAt(rt.from);
  // an automatic retarget is stamped up to 1 s before the merge that caused it
  const first = base && Date.parse(base) <= Date.parse(rt.createdAt) + (rt.auto ? 5000 : 0);
  const mg = (await runsAt(pr.merge_commit_sha, 'merge_group'))[0];
  const after = runs.length - before.length;
  const text = [
    `#${p.number}`,
    `merged ${p.mergedAt}`,
    `retarget ${rt.createdAt}${rt.auto ? ' by GitHub' : ''} from ${rt.from}`,
    `old base landed ${base ?? 'never'}${first ? ' (before retarget)' : ''}`,
    `PR runs at head before/after retarget ${before.length}/${after}`,
    `browser lanes before ${lanes.join(', ') || '-'}`,
    mg
      ? `candidate ${mg.id} created ${mg.created_at} browser=${await browserOf(mg.id)}`
      : 'no candidate',
  ].join(' | ');
  const late = !first && base && mg && base < mg.created_at;
  const { number, mergedAt } = p;
  return { number, mergedAt, text, first, late, mg, after, green: lanes.includes('success') };
});
console.log(rows.map((r) => r.text).join('\n'));
const list = (l) => `${l.length}${l.length ? ` (${l.map((r) => `#${r.number}`).join(', ')})` : ''}`;
const noRun = rows.filter((r) => r.after === 0);
console.log(
  `no PR run at the merged head after the retarget: ${noRun.length}; old base landed before the retarget ${noRun.filter((r) => r.first).length}, after it and before the candidate ${list(noRun.filter((r) => r.late))}`,
);
const since = (await gh(`${R}/pulls/${MECHANISM}`)).merged_at;
const possible = rows.filter((r) => r.mergedAt > since);
console.log(
  `merged since #${MECHANISM} landed (${since}): ${possible.length}; with a candidate of their own ${possible.filter((r) => r.mg).length}; no PR run after the retarget ${list(possible.filter((r) => r.after === 0))}`,
);
console.log(
  `cases of the condition (a PR run before the retarget with every browser lane green): ${list(possible.filter((r) => r.green))} of ${possible.length}`,
);
