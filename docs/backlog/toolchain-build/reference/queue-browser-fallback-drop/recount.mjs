// PRs merged in a month that were retargeted onto `main`: whether the old base had landed before the
// retarget, whether a PR run followed it at the merged head, what the queue candidate did with its
// browser lanes. Read-only `gh api`. `node <this file> [YYYY-MM]` (default 2026-12), minutes.
import { execFileSync } from 'node:child_process';

const REPO = 'rifty-labs/rifty';
const R = `repos/${REPO}`;
const month = process.argv[2] ?? '2026-12';
const BROWSER = [
  'e2e-chromium',
  'e2e-deploy',
  'browser-unit-chromium',
  'no-coi-chromium',
  'browser-floor-chromium',
];
const gh = (...a) =>
  JSON.parse(execFileSync('gh', ['api', ...a], { encoding: 'utf8', maxBuffer: 1 << 26 }));
const Q = `query($q:String!,$c:String){search(query:$q,type:ISSUE,first:50,after:$c){
  pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number mergedAt baseRefName
  timelineItems(first:100,itemTypes:[BASE_REF_CHANGED_EVENT]){nodes{
  ... on BaseRefChangedEvent{createdAt previousRefName currentRefName}}}}}}}`;

const merged = [];
const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
for (let d = 1; d <= days; d++) {
  const q = `repo:${REPO} is:pr is:merged merged:${month}-${String(d).padStart(2, '0')}`;
  let c = null;
  do {
    const s = gh('graphql', '-f', `q=${q}`, ...(c ? ['-f', `c=${c}`] : []), '-f', `query=${Q}`).data
      .search;
    merged.push(...s.nodes);
    c = s.pageInfo.hasNextPage ? s.pageInfo.endCursor : null;
  } while (c);
}
const changed = merged.filter((p) => p.timelineItems.nodes.length > 0);
const onMain = changed.filter(
  (p) => p.baseRefName === 'main' && p.timelineItems.nodes.at(-1).currentRefName === 'main',
);
console.log(
  `merged ${merged.length}, base changed ${changed.length}, retargeted onto main ${onMain.length}`,
);

const landed = new Map();
const landedAt = (ref) => {
  if (!landed.has(ref)) {
    const l = gh(`${R}/pulls?state=closed&head=${REPO.split('/')[0]}:${ref}&per_page=10`);
    landed.set(
      ref,
      l
        .map((p) => p.merged_at)
        .filter(Boolean)
        .sort()[0] ?? null,
    );
  }
  return landed.get(ref);
};
const browserOf = (id) => {
  const jobs = gh(`${R}/actions/runs/${id}/jobs?per_page=100`).jobs.filter((j) =>
    BROWSER.some((n) => j.name === n || j.name.startsWith(`${n} (`)),
  );
  return jobs.length ? [...new Set(jobs.map((j) => j.conclusion))].join('/') : 'none';
};
let noRun = 0;
for (const p of onMain) {
  const rt = p.timelineItems.nodes.at(-1);
  const pr = gh(`${R}/pulls/${p.number}`);
  const runs = gh(
    `${R}/actions/workflows/ci.yml/runs?head_sha=${pr.head.sha}&per_page=100`,
  ).workflow_runs.filter((r) => r.event === 'pull_request');
  const after = runs.filter((r) => r.created_at >= rt.createdAt).length;
  const base = landedAt(rt.previousRefName);
  const mg = gh(
    `${R}/actions/workflows/ci.yml/runs?head_sha=${pr.merge_commit_sha}&event=merge_group&per_page=10`,
  ).workflow_runs[0];
  if (after === 0) noRun++;
  console.log(
    [
      `#${p.number}`,
      `merged ${p.mergedAt}`,
      `retarget ${rt.createdAt} from ${rt.previousRefName}`,
      `old base landed ${base ?? 'never'}${base && base <= rt.createdAt ? ' (before retarget)' : ''}`,
      `PR runs at head before/after retarget ${runs.length - after}/${after}`,
      mg
        ? `candidate ${mg.id} created ${mg.created_at} browser=${browserOf(mg.id)}`
        : 'no candidate',
    ].join(' | '),
  );
}
console.log(`no PR run at the merged head after the retarget: ${noRun}`);
