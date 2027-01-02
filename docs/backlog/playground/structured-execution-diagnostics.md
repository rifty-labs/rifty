---
area: playground
status: draft
title: Structured install and runtime diagnostics from the workspace owner
created: 2026-07-09
why: The owner already knows real run exit/error and npm progress/provenance, but the page receives incomplete outcomes or rendered terminal text, leaving the diagnostics UI no honest structured source.
user_story: As a developer whose install or command failed, I want the diagnostic linked to the exact command, cwd, run, stage, and real exit/error, but today that context is scattered across PTY state, history, stderr, and console.
epic: actionable-ide-diagnostics
blocked_by: [playground/diagnostics-hub]
sources: [M11, ADR-0146, ADR-0182, ADR-0188]
code: [packages/workbench/src/glue/pty-protocol.ts, packages/workbench/src/glue/pty-client.ts, packages/workbench/src/workers/pty-server.ts, packages/workbench/src/glue/npm-shell-command.ts, packages/npm-client/src/installer.ts, packages/workbench/src/workers/workbench-owner-runtime.ts, packages/workbench/src/glue/project-deps.ts]
---

## Context

Carry owner-authoritative execution outcomes into the diagnostics hub: app run id/rid, command, cwd, submit/finish wall time, real exit versus transport loss, structured error code/message, and install facts already exposed by `onPackage`, `onSubstitution`, and final `InstallResult.source`. Link records to the terminal command block; keep stdout/stderr byte-for-byte and do not parse it for state.

Do not invent PID/job identity, CPU time, npm percentages, Eddy provenance before final source, or exit codes for an owner disconnect. `PtyExit.error` currently dies in the page client; transport loss needs its own outcome rather than synthetic process failure.

## Evidence 2026-08-30 — restore/promotion diagnostics slice

Folded from the Contract+RED review of
`playground/cold-restore-progress-visibility` (landed, PR #301) (dedup: same owner-to-page diagnostics
boundary; own draft withdrawn). Measured (spikes 2026-08-29/30, chromium
148.0.7778.96, playwright 1.60.0):

- Owner package `log:` sink is `process.stdout.write`
  (workbench-owner-runtime.ts:327) — no prod reader; the restore-success line
  and `reportPromotion` explanatory prose (persist-failure samples, «reload is
  unsafe until browser storage recovers»; both removed 2026-11-17 with the
  stamp-miss restore) reached zero consoles in every run.
- The active first-materialization boot branch
  (workbench-owner-runtime.ts:351/372 → `activateAndEnsure`) never reached that
  legacy `restore()` code (removed 2026-11-17); only the bare
  `promotion-refused` reason surfaces via the authority observe hook →
  `console.warn` (owner-package-state.ts `observe`) — the prose context is lost
  on every path.
- Snapshot unavailable re-probed 2026-10-26 (dev seam cookie with a malformed
  value → HTTP 400, vite8 cold deep-link): terminal 0 prints
  `snapshot-fetch-failed: … HTTP 400`, then `$ npm install` and its package
  transcript, then Vite — ADR-0278 rejected-probe visibility holds; no
  deviation. The 2026-08-30 «nothing in the viewport» reading was wrong.

## Evidence 2027-01-01 — a warning of the Workbench's own install (ensure)

Chromium (Playwright 1.60), `main` cc1d7341bc and PR optional-scripted; probe
`reference/ensure-output-unseen/probe.spec.ts` (copy it into `tests/browser-unit/`, run with `PROBE_OUT=<file>`).
A plan whose dependency has an optional package with a `postinstall`: ensure leaves it out, and npm-client says so
(`onWarning` → `npm warn …` → `openedNpm` → the owner's `log:` = `process.stdout.write`, still no prod reader; before
the PR `console.warn`). What reached anyone: `openProject` resolved, no event; DevTools console 0 messages from the
three kernel Workers, over Playwright and over CDP auto-attach (control: a page Worker and one nested in it,
`console.warn`, caught by both); the terminal nothing until typed. Only this warning was checked: no other `npm warn`
arose there. No-COI `toolchain.install` is not this gap: the same line reaches the embedder once as a `stderr` event
of the sandbox (`tests/no-coi/no-coi-optional-script-warning.spec.ts`).

Since 2027-01-02 an open installs only where there is no `node_modules`, or an empty one (ADR-0635 Corrections): the
ensure this warning comes from is that first install. The probe's project is such one; run again on the head of that
change, the same (`reference/ensure-output-unseen/keeps.txt`: `"open": {"ok": true, "messages": []}`).

These are concrete instances of this item's contract gap; resolve the surface
question (console / terminal / health UI, which severities) in this item's
refine — never as a side contract elsewhere.

## Reversibility

New owner→page structured execution mechanism is a genuine cross-realm contract → ADR before `ready`. No kernel/public SDK surface is implied.
