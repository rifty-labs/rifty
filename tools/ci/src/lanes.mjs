// Job → lane. Rules, not judgment:
// an unknown job name in the gating workflow is reported, never guessed (goal I2 counts test jobs).

/** @typedef {'change-scope' | 'static' | 'build' | 'node' | 'packed' | 'browser' | 'gate'} GatingLane */

/** Gating-workflow job name → lane. First match wins; matrix children carry `(…)`. */
export const GATING_LANES = /** @type {const} */ ([
  [/^Change scope$/, 'change-scope'],
  [/^lint-and-typecheck\b/, 'static'],
  [/^static-queue$/, 'static'], // a candidate's static stage (ADR-0323 correction 2026-12-07)
  [/^build$/, 'build'], // playground-dist for e2e-deploy: no test job
  [/^unit-and-conformance\b/, 'node'],
  // Drives Chromium, yet no browser lane: a probe never stands in for it, so every queue candidate
  // runs it, and a candidate that ran nothing more is no full (heavy) run. Until 2026-12-28 it was
  // `e2e-chromium (packed)`, below: windows hold that name.
  [/^packed-consumer$/, 'packed'],
  [
    /^(?:e2e-chromium|e2e-deploy|browser-unit-chromium|no-coi-chromium|browser-floor-chromium)\b/,
    'browser',
  ],
  [/^CI gate$/, 'gate'],
  [/^CI draft gate$/, 'gate'], // a PR's run off a push: static, build, node (2026-12-28)
  [/^CI probe gate$/, 'gate'], // a browser probe's verdict (`workflow_dispatch`: no gating run)
  // a gate its run's cancel reached before it started: GitHub lists it under the unevaluated
  // text of its `name:` expression (run 50524738331)
  [
    /^github\.event_name == 'workflow_dispatch' && 'CI probe gate' \|\| (?:github\.event_name == 'pull_request' && github\.event\.action != 'ready_for_review' && 'CI draft gate' \|\| )?'CI gate'$/,
    'gate',
  ],
]);

export const GATE_JOB = 'CI gate';
/** The verdict of a PR's run off a push: no required check (ci.yml `ci-gate` name). */
export const DRAFT_GATE_JOB = 'CI draft gate';

/**
 * @param {string} name
 * @returns {GatingLane | null}
 */
export function gatingLane(name) {
  for (const [re, lane] of GATING_LANES) if (re.test(name)) return lane;
  return null;
}

/** @param {GatingLane | null} lane */
export const isTestLane = (lane) => lane === 'node' || lane === 'packed' || lane === 'browser';

/**
 * Report lane: browser lanes split by suite, node by matrix value; other workflows by name.
 * @param {string} workflow
 * @param {string} name
 * @param {boolean} gating
 */
export function reportLane(workflow, name, gating) {
  if (!gating) return `workflow:${workflow}`;
  const lane = gatingLane(name);
  if (lane === 'browser') return name.replace(/\s*\(.*$/, '');
  if (lane === 'node') {
    const m = /\(([^,)]+)/.exec(name);
    return m ? `node:${m[1]}` : 'node';
  }
  return lane ?? `unknown:${name}`;
}

/** A job concluded red. `cancelled` counts only when not a run-level cancel (caller decides). */
export const RED = new Set(['failure', 'timed_out']);
