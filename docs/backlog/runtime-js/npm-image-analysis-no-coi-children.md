---
area: runtime-js
status: draft
title: npm in a no-COI child Worker takes the three loader passes over the image's files
created: 2026-12-26
why: ADR-0684's record lookup reaches the no-COI owner realm only; npm spawned inside a script takes the passes over npm's files as on main (~270 ms per process measured in the COI Workbench; a no-COI child unmeasured).
user_story: As an SDK embedder without cross-origin isolation, I want `npm run build` whose script calls `npm ci` to start its inner npm as fast as the outer one, but today the inner npm re-analyses all ~540 npm files it loads
sources: [docs/adr/runtime-js/0684-npm-image-carries-the-loader-analysis-of-its-files.md]
code: [packages/workbench/src/workers/no-coi-child-entry.ts, packages/workbench/src/workers/no-coi-project-command.ts]
---

## Context

ADR-0684 ships `analyzeModule`'s records in the npm image. COI: every guest Worker asks the owner for the line (`npm.analysis`). no-COI: only `runNoCoiProjectCommand` (owner realm) builds the lookup, from the line it holds (decision 5). A no-COI child Worker (`no-coi-child-entry.ts`: npm under `npm run`, `child_process` spawning `npm`) gets no lookup: `detectSyntax`/`analyzeCjsSource`/`assertCjsFunctionBody` run over npm's files, main's behaviour and cost (COI Workbench, one `npm install`: 47.7 + 173.8 + 55.0 ms removed, ADR-0684 §Measured). Behaviour is unchanged either way; this is speed only.

No match on dedup: backlog titles/`code:`, `traps.md`, ADR §Declined concepts (2026-12-26).

## Question

How does a no-COI child Worker get the line, if at all, at a cost below the passes it removes? One candidate, unmeasured: the child's existing sync `call` to the owner (it asks `NPM_MOUNT` over it, `no-coi-child-entry.ts`), the owner answering `npm.analysis` as the COI owner does — ~0.6 MB copied per child against the passes.

## Challenge

challenge: 2026-12-26 — 3 problems (final check), resolved in this draft: an unmeasured child cost stated as fact; a carrier prescribed in the Question; a `runNodeEntry` claim not in `no-coi-child-entry.ts`.
