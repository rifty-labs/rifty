---
area: perf
status: draft
title: No no-COI test starts the React Router template's `react-router dev`; on CI its start takes 20 s of startBin's 30 s
created: 2026-12-31
why: The template's dev command reaches its server through a child process that no no-COI test starts. Two such regressions (a slower child, `--conditions` ignored) leave main's no-COI page-address spec green; the row that catches them has ≈1.5× margin on the one CI runner class timed.
user_story: As an embedder on a page without cross-origin isolation, I want `startBin('react-router', ['dev'])` of the React Router template to listen within its default limit, but today nothing proves it does and on CI it takes two thirds of that limit
sources: ["issue #1814", "issue #1816", "PR #1805", "PR #1817 (audit 2026-12-29 G08)", "PR #2161", "CI runs 52869064414, 52863093929, 52857406682", docs/adr/runtime-js/0737-a-no-coi-child-gets-its-owner-s-answers-by-a-private-file.md, docs/backlog/perf/child-module-candidates-in-one-request.md]
code: [tests/no-coi/no-coi-preview-page-address.spec.ts, tests/registry-locks/nocoi-page-address/package.json, packages/runtime-js/src/ipc/no-coi-child-transport.ts, packages/runtime-js/src/internal/node-startup-options.ts]
---

## Context

Finding, 2026-12-31. Parked by the fixes manager, G08.

**What is not checked.**
- The fixture's `dev` script is `react-router dev` (React Router 8.5.5, Vite 7.3.6).
- Its CLI restarts itself in a child with `--conditions=development` (`@react-router/dev` `restartWithMergedOptions`). `react-router build` does not restart itself.
- The no-COI row "a React Router framework app hydrates at it, in dev" starts `vite` itself instead (its comment names #1816; no code marker, the row is not wrong, only narrower). No other no-COI spec names `react-router` or `--conditions` (grep of `tests/no-coi`). With COI, `tests/browser-unit/preview-page-address.spec.ts` runs `npm run dev` (`react-router dev`, Vite 8): a `--conditions` regression would likely red there, a no-COI start cost would not. The option itself has parity cases (`child_process/fork-exec-argv`); the mutant below was not run against either.

**History.**
- #1805 made the row start `react-router dev`. The whole row went from 12–16 s to 40–54 s on CI.
- The queue then had three reds: `resident bin did not listen on port 5173 within 30000ms` (#1814, #1816).
- #1816 (CI trace): the child made 8.66k synchronous file requests of ≈2.6 ms each, up to the 30 s timeout.
- #1817 moved the row back to `vite`. Since then #1791 (an absent `package.json` is looked for once), #1946 (published Worker) and #2018 (ADR-0737: answers by a private file) landed; what each gave this start was not measured.

**Start on CI now** (`startBin` until 5173 listens; candidate row):
- run 52869064414, Xeon 8573C, five starts in a row (temporary commit `a44241b203`): 19.8, 19.9, 20.4, 19.8, 20.4 s. Whole rows took 39.5–40.7 s.
- run 52863093929, Xeon 6973P-C, one start, not timed apart: whole row 40.5 s. The run is red on `browser-unit-chromium (9)`; its no-COI shard is green.
- The whole row with `vite`, on another CPU (EPYC 9V74): 11.5 s (run 52857406682, a push to main), 12.0 / 14.1 s (#1814).
- EPYC 7763, the slowest runner class (`toolchain-build/tests-within-2x-of-timeout`), was not sampled.
- These and the local times are under Playwright with its trace on (`retain-on-failure`); what the trace costs was not measured.
- 30 s is `startBin`'s documented default, so the row is tested at that value, never widened.

**Start locally** (8 cores, load 1/5/15 min):
- 4.3 s at 6.5/17.4/20.0, one start.
- 8.5–10.5 s, 4 starts, at 5–13 / 16; 5.8–7.5 s, 3 starts, at 12–14 / 14.6; 5.1 s, one start, load not noted.
- `taskset` to 4 cores: 7.6–13.4 s, 3 starts, at 12–13 / 14–15.
- The starts with the counter are apart, in the table below.
- No log is kept of the 5.8–7.5, 5.1 and 7.6–13.4 s starts, nor of any load: noted by hand.

**Where it goes.** Counted locally with a counter in `createNoCoiChildSyncApi`, never committed. It reported every 100 requests, so 6.4k and 6.3k are one step apart. The table is the child with the most requests; a second one reported 100 more, 0.1–0.4 s:

| | load 1/5 min | child requests until listen | in them | each | start |
|---|---|---|---|---|---|
| 8 cores, 3 starts | 12 / 12.5 | ≈6.4k | 2.9–3.3 s | 0.46–0.51 ms | 4.5–4.9 s |
| 4 cores, 3 starts | 8.6 / 11.6 | ≈6.3k | 4.5–5.5 s | 0.72–0.88 ms | 6.3–7.4 s |

- 4.6k of the requests are `fs.statOrNull`, 2.3k of them for paths that are not there. 0.9k are `fs.readFileHead`; `fs.lstat` 327, `fs.stat` 307 (8 cores).
- 0.46–0.88 ms is close to ADR-0737's private-window figure, 0.6–0.9 ms a call (storage in memory, no gain over the Service Worker).
- Playwright's Chromium context here is not persistent. So the row likely does not get the 0.03 ms way. This is inferred from the figures; whether the answers came by the file in memory or by the Service Worker was not read.
- How many requests the CI start makes was not counted.

**Known levers** (measured elsewhere):
- One request for all module candidates: −0.9 s of 4.2 s locally; a CI figure of 4.2 s there is an estimate from a request's price under Playwright, which that item says not to use. Declined (`perf/child-module-candidates-in-one-request`).
- A private file in a persistent profile: `stat` 0.03 ms against 0.67–0.83 ms, `next dev` 11.8–12.6 s → 1.2–1.5 s. No gain in a private window (ADR-0737).
- A memory of file metadata wider than #1791's, which is on main: rejected, each form tried broke a program (#1818; ADR-0737 §Rejected).

**Candidate row, ready.**
- Branch `t3/fix-g08-no-coi-react-router-dev-start`, `cf85d4977f` (row commit `603292bdb6`): `project.serve('react-router', ['dev'], 5173)` inside `test.step('start')`. Reverted on the branch until unparked.
- Two product mutants were run locally, not committed. With each, main's spec file is 6/6 green and the row is red:
  - every child sync request first busy-waits 4 ms (`no-coi-child-transport.ts`, first line of `exchange`) → `did not listen on port 5173 within 30000ms`. Red at 5-min load 18.5. The wait adds ≈26 s (6.4k × 4 ms), so on an idle machine with a 4.3 s start it is at the limit: wait longer there;
  - `--conditions` ignored (`node-startup-options.ts` `compile`: `conditions: Object.freeze([])`) → exit 1, `restartWithMergedOptions() … already been restarted`.

**Unpark when** the candidate row's start, timed on CI as in `a44241b203` (five starts; the job prints its CPU model), is on record from either:
- the slowest runner class, EPYC 7763;
- or a main with a change that makes the child's start cheaper (#1816). #1816 closed is not the sign: its text counts this row's return as part of the fix.

The user then decides whether the margin against 30 s suffices. If it does, the candidate row goes in unchanged.
