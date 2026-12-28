---
area: toolchain-build
status: draft
title: Drop the queue candidate's browser fallback once no open PR holds a pre-2026-12-28 CI gate
created: 2026-12-28
why: a candidate still looks up a green browser run of its PR head and runs the browser lanes without one — needed only for heads whose `CI gate` went green before the ready mark ran every lane; after them it is dead machinery
epic: ci-throughput-5x
sources: [ADR-0588]
code: [tools/checks/ci-change-scope.mjs, tools/checks/ci-gate.mjs, .github/workflows/ci.yml]
---

## Context

ADR-0588 correction 2026-12-28b. The fallback: `headProof`, `candidateProof`, `candidateHead`
(`ci-change-scope.mjs`), the gate's `merge_group` branch on `browser_proof`.

What still reaches it, each a green `CI gate` with no browser lane behind it:

- a head last run before the correction landed (open drafts included: the old green stays on the SHA);
- a stacked PR whose base branch carries the old `ci.yml`, retargeted to `main` later;
- not of the old rules: a PR whose diff was documentation-only against its stacked base, retargeted
  to `main` over a base that never landed — `edited` runs nothing.

Check: for every open PR, the head's latest green `CI gate` run has its browser jobs green or a
documentation-only `Change scope`.

## Question

The third case outlives the transition: what refuses it once the fallback is gone (a run on the base
change, or classifying a PR against `main` whatever its base)?
