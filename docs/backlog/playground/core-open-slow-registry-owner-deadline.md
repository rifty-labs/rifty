---
area: playground
status: draft
title: A core open whose registry answers slowly still rejects at the owner deadline
created: 2026-12-23
why: openProject restores packages inside one owner operation; a registry that is alive but slow runs past the 60 s silence budget, so the open rejects and the workbench dies, although a failed restore must not cost the project (ADR-0635)
sources: [PR #1047 review round 1]
code: [packages/workbench/src/workbench/workbench-browser-owner.ts, packages/workbench/src/workers/package-acquisition-authority.ts]
---

## Context

Chromium, 2026-12-23: a saved Vite project without a lock, every registry answer `429` after 9.5 s
with `Retry-After: 8`. `openProject` rejected after 60.0 s: `Workbench owner open operation … timed
out after 60000ms without owner durability progress`. A silent registry is bounded by the client
(4 attempts × 10 s) and opens `degraded` after 42 s. Same on `main` before ADR-0635.

The budget is `deployment.ownerOperationSilenceTimeoutMs`; only durability progress re-arms it
(ADR-0360), and an install before its first write makes none.

## Question

What bounds the restore inside an open below the owner's budget: abort it before `beforeLink`, or
count download progress as progress (amends ADR-0360)?
