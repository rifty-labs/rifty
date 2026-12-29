#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
// Reduce applicable CI job results into the one `CI gate` verdict (ADR-0323 §4; merge queue:
// ADR-0588). Lanes by event: a PR's push runs static + build + node (its gate is `CI draft gate`);
// its ready mark runs every lane — that green gate lets it into the merge queue; `merge_group` runs
// static, build, node and packed on the candidate (the PR merged with the queue's base), and the
// browser lanes too unless a green run of them on the PR's head stands for them (change-scope
// `browser_proof`) — the merge verdict; a push to main whose SHA a green `merge_group` run proved (`proof`) skips the node and
// packed lanes, and the browser lanes when a run it names passed them on this tree
// (`browser_proof`), any other push runs them all. Heavy jobs carry `!cancelled() && code !=
// 'false'`, so when change-scope dies they fail open and run; the gate still names the dead
// dependency. A non-green static stage withholds the heavy lanes: red, never a cancelled or absent
// gate (correction 2026-12-06). The deploy lane serves the build's playground-dist and waits on it:
// a non-green build is red here and withholds that lane. When a lane had to run, its shards
// (tools/ci/run-shard.mjs, run-vitest-shard.mjs) must together execute its full list, each test once.
import { fileURLToPath } from 'node:url';

/** The node job's lanes (ci.yml `unit-and-conformance`): all a draft's run reports. */
export const NODE_TEST_ID_LANES = ['node-run', 'node-host-load', 'isolate-host'];

/** The event of a browser probe: `gh workflow run ci.yml --ref <branch>` (ADR-0588 correction 2026-12-19). */
export const PROBE_EVENT = 'workflow_dispatch';
/** The one `pull_request` action that runs every lane; any other runs a draft's (ci.yml). */
export const READY_ACTION = 'ready_for_review';
/** The job carrying a probe's verdict (ci.yml `ci-gate` name). */
export const PROBE_GATE = 'CI probe gate';

/** Lanes whose shards report test ids (ci.yml artifacts `test-ids-*`); any other lane is red. */
export const TEST_ID_LANES = [
  ...NODE_TEST_ID_LANES,
  'browser-unit',
  'no-coi',
  'browser-floor',
  'e2e-heavy',
  'e2e-light',
  'e2e-prod',
  'e2e-hosted',
  'landing',
];

/** The browser jobs' lanes: all a probe runs. */
export const BROWSER_TEST_ID_LANES = TEST_ID_LANES.filter((l) => !NODE_TEST_ID_LANES.includes(l));

const sample = (ids) =>
  `${ids.slice(0, 5).join('; ')}${ids.length > 5 ? ` (+${ids.length - 5} more)` : ''}`;

/** Union of executed test ids per lane = its --list, each id in exactly one shard. */
export function checkTestIds(reports, lanes = TEST_ID_LANES) {
  const errors = [];
  for (const r of reports) {
    if (!TEST_ID_LANES.includes(r.lane))
      errors.push(`test ids: lane '${r.lane}' has no CI gate entry`);
  }
  for (const lane of lanes) {
    const mine = reports.filter((r) => r.lane === lane);
    if (mine.length === 0) {
      errors.push(`${lane}: no test-ids report — a shard never ran or did not upload`);
      continue;
    }
    const totals = [...new Set(mine.map((r) => r.total))];
    if (totals.length !== 1) {
      errors.push(`${lane}: shards disagree on the shard total (${totals.join(', ')})`);
      continue;
    }
    for (let i = 1; i <= totals[0]; i++) {
      const n = mine.filter((r) => r.shard === i).length;
      if (n !== 1) errors.push(`${lane}: shard ${i}/${totals[0]} has ${n} reports; expected 1`);
    }
    for (const r of mine) {
      if (!(r.shard >= 1 && r.shard <= totals[0]))
        errors.push(`${lane}: stray shard ${r.shard}/${totals[0]}`);
    }
    if (mine.length > 1) {
      const listed = JSON.stringify([...mine[0].listed].sort());
      if (mine.some((r) => JSON.stringify([...r.listed].sort()) !== listed)) {
        errors.push(
          `${lane}: shards listed different tests — no single full list to check against`,
        );
        continue;
      }
    }
    const full = new Set(mine[0].listed);
    if (full.size === 0) errors.push(`${lane}: --list found zero tests`);
    const ranIn = new Map();
    for (const r of mine) {
      if (r.executed.length === 0)
        errors.push(`${lane}: shard ${r.shard}/${r.total} executed zero tests`);
      for (const id of r.executed) ranIn.set(id, [...(ranIn.get(id) ?? []), r.shard]);
    }
    const twice = [...ranIn]
      .filter(([, s]) => s.length > 1)
      .map(([id, s]) => `${id} [${s.join(',')}]`);
    if (twice.length > 0)
      errors.push(`${lane}: ${twice.length} tests ran in more than one shard: ${sample(twice)}`);
    const extra = [...ranIn.keys()].filter((id) => !full.has(id));
    if (extra.length > 0)
      errors.push(`${lane}: ${extra.length} executed tests are not in --list: ${sample(extra)}`);
    const lost = [...full].filter((id) => !ranIn.has(id));
    if (lost.length > 0)
      errors.push(`${lane}: ${lost.length} listed tests executed in no shard: ${sample(lost)}`);
  }
  return errors;
}

/**
 * Recorded durations (tools/ci/test-durations.json) against what each lane's shards ran: printed as
 * notices, never red. Durations only balance shards; membership is checkTestIds'. A duration is one
 * sample on one VM class (≈ ×1.45 apart), so a threshold on it would be a flaky gate, and a
 * browser lane's stale record would surface only on the queue candidate (an ejection for a
 * weight line). Per lane: units with no record (they weigh the mean), records no shard ran
 * (renamed, split, deleted or moved out of the lane; judged only for a lane whose reports are
 * complete) and units off their record by a ratio past SHRINK and by 60 s (either way misweighs
 * the plan). A record or report it cannot read is one more notice, never a throw. Seen as
 * `::notice::` annotations of the `CI gate` job, run summary page.
 */
// About 0.7: between 0.78 (runner-class spread ≈ ×1.28) and 0.64 (no-coi streams-scenario, recorded
// 428 s, ran 274 s). Growth mirrors it, about ×1.43: between 1.28 and 1/0.64 ≈ 1.56. The 3-class
// extreme (≈ ×1.45, map 19) can still note a class change. Watched, moved by data.
const SHRINK = 0.7;

export function durationNotes(reports, readRecord) {
  try {
    return judgeDurations(reports, JSON.parse(readRecord()));
  } catch (error) {
    return [`recorded durations not judged: ${error instanceof Error ? error.message : error}`];
  }
}

function judgeDurations(reports, recorded) {
  const notes = [];
  for (const lane of [...new Set(reports.map((r) => r.lane))].sort()) {
    const rec = recorded[lane];
    if (!rec) continue;
    const seconds = Object.assign(
      {},
      ...reports.filter((r) => r.lane === lane).map((r) => r.durations ?? {}),
    );
    const missing = Object.keys(seconds).filter((u) => !(u in rec));
    const gone =
      checkTestIds(reports, [lane]).length > 0
        ? []
        : Object.keys(rec).filter((u) => !(u in seconds));
    const off = (past) =>
      Object.entries(seconds)
        .filter(([u, s]) => u in rec && past(s, rec[u]) && Math.abs(s - rec[u]) > 60)
        .map(([u, s]) => `${u} ${Math.round(s)} s (recorded ${rec[u]})`);
    const grown = off((s, r) => s > r / SHRINK);
    const shrunk = off((s, r) => s < r * SHRINK);
    if (missing.length > 0)
      notes.push(
        `${lane}: ${missing.length} units without a recorded duration: ${sample(missing)}`,
      );
    if (gone.length > 0)
      notes.push(`${lane}: ${gone.length} recorded units no shard ran: ${sample(gone)}`);
    if (grown.length > 0)
      notes.push(`${lane}: ${grown.length} units past about ×1.43 their record: ${sample(grown)}`);
    if (shrunk.length > 0)
      notes.push(
        `${lane}: ${shrunk.length} units under about 0.7 of their record: ${sample(shrunk)}`,
      );
  }
  if (notes.length > 0)
    notes.push(
      'refresh: node tools/ci/shard-plan.mjs record <run dir>... (a downloaded test-ids-* dir per run; median per unit)',
    );
  return notes;
}

/** A worker's event loop blocked this long sits within ×1.5 of Vitest 3.2's fixed 60 s RPC timer. */
export const LOOP_GAP_NOTICE_SECONDS = 40;

/**
 * Vitest files whose worker's event loop stood still over LOOP_GAP_NOTICE_SECONDS (report
 * `loopGaps`, tools/ci/vitest-loop-gap.ts), with the shard's CPU: notices, never red. Past 60 s
 * Vitest itself fails the run with `Timeout calling "onTaskUpdate"` and names no file (trap
 * vitest-worker-blocked-60s); this names it before then.
 */
export function loopGapNotes(reports) {
  return reports.flatMap((r) =>
    Object.entries(r.loopGaps ?? {})
      .filter(([, s]) => s > LOOP_GAP_NOTICE_SECONDS)
      .map(
        ([u, s]) =>
          `${r.lane} ${r.shard}/${r.total}: ${u} blocked its worker's event loop ${s} s (CPU ${r.cpu || 'unknown'}); Vitest's worker RPC fails the run at 60 s (trap vitest-worker-blocked-60s)`,
      ),
  );
}

/**
 * Jobs a `merge_group` run must have concluded for its proof of a push to main (ci-change-scope.mjs
 * `queueProof`): `light` success; `skipped` skipped; `always` success with `browser` all success or
 * all skipped (a green run of the PR's head stood for them), or both skipped (a docs-only candidate); `build`
 * success, or skipped beside a docs-only one's lanes (a process-only one). `browser` = what that run
 * stands for, and must itself have passed. The gate job's `needs` minus change-scope
 * (ci-change-scope.test.ts pins it).
 */
export const QUEUE_PROOF_JOBS = {
  light: ['static-queue', 'CI gate'],
  build: ['build'],
  // the PR-run static job: a candidate runs `static-queue` instead (ADR-0323 correction 2026-12-07)
  skipped: ['lint-and-typecheck'],
  always: ['unit-and-conformance', 'packed-consumer'],
  browser: [
    'e2e-chromium',
    'e2e-deploy',
    'browser-unit-chromium',
    'no-coi-chromium',
    'browser-floor-chromium',
  ],
};

/** What this event's gate expects: printed on every run, green or red. */
export function expectation(event, proof, code, processScope = '', browserProof = '', action = '') {
  if (event === 'push' && proof)
    return `push: tree proven by merge_group run ${proof} (same SHA, its CI gate green there) — node and packed lanes skipped; ${browserProof ? `browser lanes passed in run ${browserProof} (this tree, or one only documentation away) — skipped` : 'its browser lanes rested on a run of the PR head, or an older landing still owes them — browser lanes run here'}`;
  if (code === 'false' && processScope === 'true')
    return `${event || 'unknown event'}: process-only — the static job runs the lanes that read process files (pr:check --process); build, node and browser lanes skipped`;
  if (code === 'false')
    return `${event || 'unknown event'}: documentation-only — static + build; node and browser lanes skipped`;
  if (event === 'pull_request')
    return action === READY_ACTION
      ? 'pull_request, ready: every lane on this head (static, build, node, packed, browser) — this gate admits the PR to the merge queue'
      : 'pull_request, draft: static + build + node; the ready mark runs every lane, and only its `CI gate` admits the PR to the merge queue';
  if (event === PROBE_EVENT)
    return `${PROBE_EVENT}: browser probe — build + browser lanes on this head; static and node are its PR run's; no \`CI gate\`: it neither admits to the queue nor blocks it`;
  if (event === 'merge_group')
    return browserProof
      ? `merge_group: static, build, node and packed on this tree; browser lanes skipped — run ${browserProof} passed them on the PR's head, the push to main runs them on the landed tree`
      : "merge_group: every lane on this tree (static, build, node, packed, browser): no green browser run of the PR's head stands for the browser lanes (the reason: `Change scope` log)";
  return `${event || 'unknown event'}: every lane on this tree (static, build, node, packed, browser)`;
}

export function evaluateGate({
  event,
  action = '',
  code,
  changeScope,
  lint,
  staticQueue,
  build,
  unit,
  packed,
  e2e,
  deploy,
  browserUnit,
  noCoi,
  browserFloor,
  proof,
  browserProof,
  testIds,
  process: processScope = '',
  staticProcess = '',
}) {
  const errors = [];
  const require = (name, actual, expected) => {
    if (actual !== expected) errors.push(`${name} concluded '${actual}'; expected '${expected}'`);
  };
  // The static stage: `lint-and-typecheck`, which the lanes wait for; on a merge_group candidate
  // `static-queue` runs it beside the lanes instead (ADR-0323 correction 2026-12-07). The other
  // job of the pair must be skipped: one that ran, or a skipped/cancelled required one, is red.
  // A probe runs neither: static and node are its head's PR run's.
  const queue = event === 'merge_group';
  const probe = event === PROBE_EVENT;
  require('lint-and-typecheck', lint, queue || probe ? 'skipped' : 'success');
  require('static-queue', staticQueue, queue ? 'success' : 'skipped');
  // the lanes' own `if`: a static stage they wait for withholds them when not green
  const waited = queue || probe ? 'success' : lint;
  // process-only (change-scope `process`): the static job ran `pr:check --process` by its own
  // classification of the same diff, build skipped. Both must agree; one class on a dead
  // change-scope is no class (its red is named below).
  const proc = processScope === 'true' && changeScope === 'success';
  if (processScope === 'true' && code !== 'false')
    errors.push(
      `change-scope emitted process='true' with code='${code}': process-only is documentation-only`,
    );
  if ((staticProcess === 'true') !== proc)
    errors.push(
      `static job classified process='${staticProcess}', change-scope process='${processScope}' (${changeScope}): the static stage ran for another scope`,
    );
  require('build', build, proc && code === 'false' ? 'skipped' : 'success');
  const draft = event === 'pull_request' && action !== READY_ACTION;

  let heavyExpected = 'success';
  if (code === 'true') {
    require('change-scope', changeScope, 'success');
  } else if (code === 'false') {
    require('change-scope', changeScope, 'success');
    heavyExpected = 'skipped';
    // change-scope reads a dispatch as code: a probe with no browser lane proved nothing
    if (probe) errors.push("change-scope emitted code='false' on a probe: it has no diff to read");
  } else if (changeScope === 'success') {
    errors.push(`change-scope emitted invalid code='${code}'`);
  } else {
    const next =
      waited !== 'success'
        ? 'heavy lanes withheld behind the static stage — fix it and push'
        : "heavy suite fails open; a red your diff doesn't explain → docs/process/rules/flake-incidents.md";
    errors.push(`change-scope concluded '${changeScope}' before classifying; ${next}`);
  }

  // a proof rests only on what the classifier read (a dead change-scope emits none), and names
  // a run id: any other text (`null`, `undefined`) is a broken classifier, not a proof
  const names = (/** @type {string} */ p) =>
    /^\d+$/.test(p) && changeScope === 'success' && code === 'true';
  const proven = Boolean(proof) && names(proof) && event === 'push';
  if (proof && !proven)
    errors.push(
      `queue proof '${proof}' on a ${event || 'unknown'} run (code='${code}'): only a classified push to main may rest on one, naming a merge_group run id`,
    );
  // the browser lanes' stand-in: a run of a candidate's PR head, or for a proven push the run
  // that passed them on this tree
  const browserProven =
    Boolean(browserProof) && names(browserProof) && (proven || (queue && !proof));
  if (browserProof && !browserProven)
    errors.push(
      `browser proof '${browserProof}' on a ${event || 'unknown'} run (code='${code}', queue proof '${proof}'): only a classified candidate or a push the queue proved may rest on one, naming a run id`,
    );

  if (waited !== 'success' && heavyExpected === 'success' && !(proven && browserProven)) {
    heavyExpected = 'skipped';
    errors.push(
      'heavy lanes withheld behind non-green static stage — fix lint-and-typecheck and push',
    );
  }
  // a draft never runs the packed or browser lanes: its ready mark does
  const nodeExpected = proven || probe ? 'skipped' : heavyExpected;
  const packedExpected = proven || draft ? 'skipped' : heavyExpected;
  const browserExpected = browserProven || draft ? 'skipped' : heavyExpected;
  let deployExpected = browserExpected;
  if (deployExpected === 'success' && build !== 'success') {
    deployExpected = 'skipped';
    errors.push('e2e-deploy withheld behind non-green build (its playground-dist) — fix and push');
  }
  require('unit-and-conformance', unit, nodeExpected);
  require('packed-consumer', packed, packedExpected);
  require('e2e-chromium', e2e, browserExpected);
  require('e2e-deploy', deploy, deployExpected);
  require('browser-unit-chromium', browserUnit, browserExpected);
  require('no-coi-chromium', noCoi, browserExpected);
  require('browser-floor-chromium', browserFloor, browserExpected);
  // every lane that had to run ran its full list
  const ran = [
    ...(nodeExpected === 'success' ? NODE_TEST_ID_LANES : []),
    ...(browserExpected === 'success' ? BROWSER_TEST_ID_LANES : []),
  ];
  if (ran.length > 0) errors.push(...checkTestIds(testIds, ran));
  return errors;
}

function readTestIds(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}

function main() {
  const event = process.env.EVENT ?? '';
  const action = process.env.ACTION ?? '';
  const proof = process.env.PROOF ?? '';
  const browserProof = process.env.BROWSER_PROOF ?? '';
  process.stdout.write(
    `${expectation(event, proof, process.env.CODE ?? '', process.env.PROCESS ?? '', browserProof, action)}\n`,
  );
  const testIds = readTestIds(process.env.TEST_IDS_DIR ?? 'test-ids');
  const readRecord = () =>
    readFileSync(new URL('../ci/test-durations.json', import.meta.url), 'utf8');
  const errors = evaluateGate({
    event,
    action,
    code: process.env.CODE ?? '',
    changeScope: process.env.CHANGE_SCOPE_RESULT ?? '',
    lint: process.env.LINT_RESULT ?? '',
    staticQueue: process.env.STATIC_QUEUE_RESULT ?? '',
    build: process.env.BUILD_RESULT ?? '',
    unit: process.env.UNIT_RESULT ?? '',
    packed: process.env.PACKED_RESULT ?? '',
    e2e: process.env.E2E_RESULT ?? '',
    deploy: process.env.DEPLOY_RESULT ?? '',
    browserUnit: process.env.BROWSER_UNIT_RESULT ?? '',
    noCoi: process.env.NO_COI_RESULT ?? '',
    browserFloor: process.env.BROWSER_FLOOR_RESULT ?? '',
    proof,
    browserProof,
    testIds,
    process: process.env.PROCESS ?? '',
    staticProcess: process.env.STATIC_PROCESS ?? '',
  });
  for (const note of [...loopGapNotes(testIds), ...durationNotes(testIds, readRecord)])
    process.stdout.write(`::notice::${note}\n`);
  for (const error of errors) process.stdout.write(`::error::${error}\n`);
  if (errors.length > 0) process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
