#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PROBE_EVENT, PROBE_GATE, QUEUE_PROOF_JOBS } from './ci-gate.mjs';

const DOCUMENT_BASENAMES = new Set([
  'AGENTS.MD',
  'CHANGELOG.MD',
  'CLAUDE.MD',
  'CODE_OF_CONDUCT.MD',
  'CONTRIBUTING.MD',
  'LICENSE',
  'LICENSE.MD',
  'LICENSE.TXT',
  'README.MD',
  'README.MDX',
  'SECURITY.MD',
]);

// Agent instructions and workflows (`.agents/`, `.claude/`) are prose/prompts no
// lane exercises: documentation for the heavy gates.
const DOCUMENT_PREFIXES = ['docs/', '.agents/', '.claude/'];
// Changelog fragments (tools/publishing/fold-changes.mjs): CHANGELOG entries.
const CHANGELOG_FRAGMENT =
  /^(?:(?:apps|examples|packages|services|tools)\/[^/]+\/)?changes\/[^/]+\.md$/u;

export function isDocumentationOnlyPath(path) {
  if (DOCUMENT_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  if (CHANGELOG_FRAGMENT.test(path)) return true;
  const basename = path.slice(path.lastIndexOf('/') + 1).toUpperCase();
  return DOCUMENT_BASENAMES.has(basename);
}

/**
 * Process files: how we work (skills, process docs, AGENTS.md, backlog items, ADRs, changelog
 * fragments). Only Markdown, the skills' `agents/openai.yaml` and `.claude/skills/<name>` links:
 * of the static + build lanes only `PROCESS_READERS` (pr-check.mjs) read such a file (strace
 * probe 2026-12-16); biome 1.9 parses neither md nor yaml, no lock carrier is `.md`. Backlog
 * `reference/` is oracle data tests read: not process.
 */
const PROCESS_PATHS = [
  /^(?:AGENTS|CLAUDE)\.md$/u,
  /^\.(?:agents|claude)\/.+\.md$/u,
  /^\.agents\/skills\/[^/]+\/agents\/openai\.yaml$/u,
  /^\.claude\/skills\/[^/.]+$/u,
  /^docs\/(?:process|adr)\/.+\.md$/u,
  /^docs\/backlog\/(?!(?:.*\/)?reference\/).+\.md$/u,
  CHANGELOG_FRAGMENT,
];

export function isProcessPath(path) {
  return PROCESS_PATHS.some((re) => re.test(path));
}

/** Every path a process file, non-empty: the fast lane (ci.yml); anything else the full gate. */
export function processOnly(paths) {
  return paths.length > 0 && paths.every(isProcessPath);
}

export function requiresHeavyCi(paths) {
  // An empty diff is unexpected for a PR event. Fail open rather than silently
  // weakening the gate if GitHub's event SHAs or checkout behavior drift.
  return paths.length === 0 || paths.some((path) => !isDocumentationOnlyPath(path));
}

export function changedPathsBetween(base, head, cwd = process.cwd()) {
  const output = execFileSync(
    'git',
    ['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`, '--'],
    {
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  return output.split('\0').filter(Boolean);
}

/**
 * @typedef {{ id: number, event: string, head_sha: string, path: string, run_attempt?: number }} Run
 * @typedef {{ name: string, conclusion: string | null }} Job
 * @typedef {{ run: number | null, why: string[] }} Proof
 */

/** Every job `name` (matrix children too) concluded `c`, at least one. @param {Job[]} jobs */
const all = (jobs, /** @type {string} */ name, /** @type {string} */ c) => {
  const of = jobs.filter((j) => j.name === name || j.name.startsWith(`${name} (`));
  return of.length > 0 && of.every((j) => j.conclusion === c);
};
const notGreen = (/** @type {Job[]} */ jobs, /** @type {string[]} */ names) =>
  names.filter((name) => !all(jobs, name, 'success'));

/**
 * A push to main the merge queue already proved: the queue fast-forwards main to the candidate it
 * tested, so the push's SHA is that `merge_group` run's head (same SHA ⇒ same tree). Proof = a
 * `merge_group` run of this workflow at `sha` whose `CI gate` and static/build jobs succeeded and
 * whose node + packed jobs all succeeded with the browser lanes all green or all skipped (it rested
 * on a probe: `browserProof` decides whether main owes them), or every one of them skipped (a
 * docs-only candidate; build too may skip there: a process-only one). Anything else is no proof:
 * the push runs the full gate.
 * @param {Run[]} runs
 * @param {(id: number) => Promise<Job[]>} jobsOf
 * @param {string} sha
 * @param {string} path workflow file of this run (`.github/workflows/ci.yml`)
 * @returns {Promise<Proof>}
 */
export async function queueProof(runs, jobsOf, sha, path) {
  const why = [];
  const { light, build, skipped, always, browser } = QUEUE_PROOF_JOBS;
  for (const run of runs) {
    if (run.event !== 'merge_group' || run.head_sha !== sha || run.path !== path) continue;
    const jobs = await jobsOf(run.id);
    const every = (/** @type {string[]} */ names, /** @type {string} */ c) =>
      names.every((name) => all(jobs, name, c));
    const ran =
      every(always, 'success') && (every(browser, 'success') || every(browser, 'skipped'));
    const docs = every([...always, ...browser], 'skipped');
    const bad = [
      ...notGreen(jobs, light),
      ...skipped.filter((name) => !all(jobs, name, 'skipped')),
      // a process-only candidate skips build, docs-only lanes beside it
      ...notGreen(jobs, build).filter((name) => !(docs && all(jobs, name, 'skipped'))),
    ];
    if (bad.length === 0 && (ran || docs)) return { run: run.id, why };
    why.push(
      `merge_group run ${run.id}: ${[...bad, ...(ran || docs ? [] : ['lanes neither green nor skipped as a probe or a docs-only scope skips them'])].join(', ')}`,
    );
  }
  if (why.length === 0) why.push(`no merge_group run of ${path} at ${sha}`);
  return { run: null, why };
}

const RED = new Set(['failure', 'timed_out']);

/**
 * The run whose green browser lanes on `sha` stand for its queue candidate's (ADR-0588 corrections
 * 2026-12-28, 2026-12-28b): the ready mark's run — the queue admitted the PR on its `CI gate`, so
 * its latest attempt counts, and every browser job must have run there: a head whose run predates
 * the ready-mark rule has a green `CI gate` over skipped ones. Else a green browser probe, first
 * attempt: one red on the head — a red gate or job, a re-run — and none counts (a red stays red: a
 * second probe is a re-roll, also one that cancelled the first after its red); a probe cancelled or
 * unfinished without a red has no vote.
 * @param {Run[]} runs
 * @param {(id: number) => Promise<Job[]>} jobsOf
 * @param {string} sha the PR head
 * @param {string} path workflow file of this run
 * @returns {Promise<Proof>}
 */
export async function headProof(runs, jobsOf, sha, path) {
  const why = [];
  let green = null;
  let red = false;
  for (const run of runs) {
    if (run.head_sha !== sha || run.path !== path) continue;
    if (run.event !== PROBE_EVENT && run.event !== 'pull_request') continue;
    const jobs = await jobsOf(run.id);
    if (run.event === 'pull_request') {
      const off = notGreen(jobs, ['CI gate', ...QUEUE_PROOF_JOBS.browser]);
      if (off.length === 0) return { run: run.id, why: [] };
      why.push(`pull_request run ${run.id}: ${off.join(', ')} not green`);
      continue;
    }
    const bad = notGreen(jobs, [PROBE_GATE, ...QUEUE_PROOF_JOBS.browser]);
    if (run.run_attempt !== 1) bad.push(`attempt ${run.run_attempt}`);
    if (bad.length === 0) green ??= run.id;
    else why.push(`probe run ${run.id}: ${bad.join(', ')} not green`);
    red ||= run.run_attempt !== 1 || jobs.some((j) => RED.has(j.conclusion ?? ''));
  }
  if (green === null && why.length === 0) why.push(`no browser run of ${sha}`);
  return { run: red ? null : green, why };
}

/** Steps back over documentation landings; past it the browser lanes simply run. */
const LOOK_BACK = 20;

/**
 * The run whose green browser lanes stand for a push to main: this SHA's own candidate or push run,
 * or that of an older main commit only documentation away; first attempt (a re-run into green is no
 * reading of main). Main's runs replace one another while
 * they wait (ci.yml `concurrency`): a documentation push may be the one left to run the browser
 * lanes a code push before it owed.
 * @param {string} sha
 * @param {(sha: string) => Promise<Run[]>} runsOf
 * @param {(id: number) => Promise<Job[]>} jobsOf
 * @param {string} path
 * @param {(sha: string) => string | null} docsParent the commit's first parent when it landed
 *   documentation only, else null
 * @returns {Promise<number | null>}
 */
export async function browserProof(sha, runsOf, jobsOf, path, docsParent) {
  /** @type {string | null} */
  let at = sha;
  for (let n = 0; at !== null && n < LOOK_BACK; n++) {
    for (const run of await runsOf(at)) {
      if (run.event !== 'merge_group' && run.event !== 'push') continue;
      if (run.head_sha !== at || run.path !== path || run.run_attempt !== 1) continue;
      const jobs = await jobsOf(run.id);
      if (notGreen(jobs, ['CI gate', ...QUEUE_PROOF_JOBS.browser]).length === 0) return run.id;
    }
    at = docsParent(at);
  }
  return null;
}

/** A commit's parents, first first; [] for an unknown one. */
function parentsOf(/** @type {string} */ sha, cwd = process.cwd()) {
  try {
    const args = ['rev-list', '--parents', '-n', '1', sha, '--'];
    const stdio = /** @type {const} */ (['ignore', 'pipe', 'ignore']);
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio }).trim().split(' ').slice(1);
  } catch {
    return [];
  }
}

/**
 * The PR head a candidate merges: the second parent of a merge commit standing on the queue's base
 * (merge method MERGE, one PR per candidate). Any other shape names no head.
 */
export function candidateHead(
  /** @type {string} */ base,
  /** @type {string} */ candidate,
  cwd = process.cwd(),
) {
  const [first, head, ...more] = parentsOf(candidate, cwd);
  return first === base && head && more.length === 0 ? head : null;
}

/**
 * GitHub REST reads for the proofs, bounded; any failure throws (the caller fails closed).
 * @param {{ apiUrl: string, repo: string, token: string, path: string }} o path: workflow file
 */
export function githubRuns({ apiUrl, repo, token, path: workflow }) {
  const get = async (/** @type {string} */ path) => {
    const res = await fetch(`${apiUrl}/repos/${repo}/${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      signal: AbortSignal.timeout(30_000), // the lanes wait for this job
    });
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
    return res.json();
  };
  return {
    /** @param {string} sha this workflow's runs at it, every event */
    async runs(sha) {
      const file = workflow.slice(workflow.lastIndexOf('/') + 1);
      const r = await get(`actions/workflows/${file}/runs?head_sha=${sha}&per_page=100`);
      if (r.total_count > r.workflow_runs.length) throw new Error('runs: page short of total');
      return r.workflow_runs;
    },
    /** @param {number} id latest attempt's jobs */
    async jobs(id) {
      const r = await get(`actions/runs/${id}/jobs?per_page=100`);
      if (r.total_count > r.jobs.length) throw new Error(`run ${id} jobs: page short of total`);
      return r.jobs;
    },
  };
}

/** This run's workflow file and the API; throws when the environment names neither. */
function github() {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_WORKFLOW_REF } = process.env;
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN || !GITHUB_WORKFLOW_REF)
    throw new Error('GITHUB_API_URL/REPOSITORY/TOKEN/WORKFLOW_REF unset');
  // `owner/repo/.github/workflows/ci.yml@refs/heads/main` → `.github/workflows/ci.yml`
  const path = GITHUB_WORKFLOW_REF.slice(
    GITHUB_REPOSITORY.length + 1,
    GITHUB_WORKFLOW_REF.lastIndexOf('@'),
  );
  const o = { apiUrl: GITHUB_API_URL, repo: GITHUB_REPOSITORY, token: GITHUB_TOKEN, path };
  return { path, ...githubRuns(o) };
}

const message = (/** @type {unknown} */ error) =>
  error instanceof Error ? error.message : String(error);

/**
 * @param {{ code: boolean, reason: string, paths?: string[], process?: boolean,
 *   proof?: number | null, browserProof?: number | null }} r
 */
function writeResult({ code, reason, paths = [], process: proc = false, proof, browserProof: b }) {
  process.stdout.write(
    `code=${code}\nproof=${proof ?? ''}\nprocess=${proc}\nbrowser_proof=${b ?? ''}\n`,
  );
  const detail = paths.length === 0 ? '' : ` paths=${JSON.stringify(paths)}`;
  process.stderr.write(`heavy CI ${code ? 'enabled' : 'skipped'}: ${reason}${detail}\n`);
}

function classify(base, head, what) {
  try {
    const paths = changedPathsBetween(base, head);
    const code = requiresHeavyCi(paths);
    const proc = processOnly(paths);
    const reason = code
      ? 'code-affecting or empty diff'
      : `${proc ? 'process-only' : 'documentation-only'} ${what}`;
    return { code, paths, reason, process: proc };
  } catch (error) {
    return { code: true, reason: `diff classification failed open (${message(error)})` };
  }
}

/** A candidate's browser lanes: skipped only for a green run of the very head it merges. */
async function candidateProof(base, candidate) {
  try {
    const head = candidateHead(base, candidate);
    if (head === null)
      return { run: null, why: `${candidate} is no merge of one PR head on ${base}` };
    const { path, runs, jobs } = github();
    const { run, why } = await headProof(await runs(head), jobs, head, path);
    return { run, why: run === null ? why.join('; ') : `run ${run} of head ${head}` };
  } catch (error) {
    return { run: null, why: `browser run unreadable (${message(error)})` };
  }
}

/** A push to main: what its candidate proved, and which run its browser lanes rest on. */
async function pushScope(sha) {
  const full = { code: true };
  try {
    const { path, runs, jobs } = github();
    const { run: proof, why } = await queueProof(await runs(sha), jobs, sha, path);
    if (proof === null)
      return { ...full, reason: `push receives the full gate: ${why.join('; ')}` };
    const proven = `tree proven by merge_group run ${proof}`;
    try {
      const run = await browserProof(sha, runs, jobs, path, (at) => {
        const [parent] = parentsOf(at);
        return parent && !requiresHeavyCi(changedPathsBetween(parent, at)) ? parent : null;
      });
      const reason = `${proven}; browser lanes ${run === null ? 'owed: they run here' : `passed in run ${run}`}`;
      return { ...full, proof, browserProof: run, reason };
    } catch (error) {
      return { ...full, proof, reason: `${proven}; browser lanes run here (${message(error)})` };
    }
  } catch (error) {
    return { ...full, reason: `queue proof unreadable, full gate (${message(error)})` };
  }
}

async function main() {
  const [eventName, base, head] = process.argv.slice(2);
  if (eventName === 'pull_request') return writeResult(classify(base, head, 'PR'));
  // the candidate against the queue's base (its first parent): exactly what the PR adds to main
  if (eventName === 'merge_group') {
    if (!base || !head)
      return writeResult({ code: true, reason: 'merge_group without base/head: full gate' });
    const scope = classify(base, head, 'merge-queue candidate');
    if (!scope.code) return writeResult(scope);
    // `static-queue` runs this too, for `process` alone: it holds no token and reads no run
    if (!process.env.GITHUB_TOKEN)
      return writeResult({
        ...scope,
        reason: `${scope.reason}; no token: browser run not looked up`,
      });
    const { run, why } = await candidateProof(base, head);
    const lanes = run === null ? 'browser lanes run here' : 'browser lanes skipped';
    return writeResult({
      ...scope,
      browserProof: run,
      reason: `${scope.reason}; ${lanes}: ${why}`,
    });
  }
  if (eventName === 'push' && head) return writeResult(await pushScope(head));
  writeResult({ code: true, reason: `${eventName || 'unknown event'} receives the full gate` });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
