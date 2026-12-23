---
area: perf
status: draft
title: Ordinary no-COI bench pairs have no command for the dist hash their rule requires
created: 2026-12-23
why: The "not slower" rule voids a series whose trees' `dist` changed, but for apply, install and build pairs each taker hashes with a script of their own, so two takers can hash different files.
epic: no-coi-composable-sandbox
sources: [PR #1008, tools/perf/no-coi-build/README.md §"Not slower"]
code: [tools/perf/no-coi-build.mjs]
---

## Context

`tools/perf/no-coi-build/README.md` §"Not slower": apply, install and build keep ordinary pairs,
taken by hand with `run --runs 1` per side, and "Hash each tree's `dist` (the files `pairs` hashes)
before the first pair and after the last". The hash `pairs` takes is `distHash` in
`tools/perf/no-coi-build.mjs`, called only by `takePairs`: no command prints it for a tree.
