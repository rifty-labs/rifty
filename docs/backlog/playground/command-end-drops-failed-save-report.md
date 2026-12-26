---
area: playground
status: draft
title: A Workbench command whose saves failed returns to the prompt with no sign of it
created: 2026-12-26
why: a quota-exhausted install looks finished and saved; the user learns of the loss only from a later Save receipt or a reload
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/adr/vfs/0682-a-sync-request-joins-the-replica-s-spaced-batch.md]
code: [packages/workbench/src/workers/workbench-project-runtime.ts]
---

## Context

Code read (not reproduced; #1611 review, 2026-12-26, on main too). At a command's end the Workbench
admits what it wrote (ADR-0643 §6) with `void options.authority.flush()` in
`workbench-project-runtime.ts`: the report, dirty after a failed replica batch, is dropped. No health
event reaches the terminal or the embedder; the failure is visible in a later `flush()`/Save receipt
or the guest's next `fsync` (`EIO`).

Attempted user path (not run): a project near its OPFS quota, `pnpm add <large package>`, prompt
returns; reload shows a tree without the install.

## Question

Should a command whose saves failed say so when the prompt returns (terminal line, embedder event,
both), and what does it say once a later batch carries the loss (ADR-0682 §4)?
