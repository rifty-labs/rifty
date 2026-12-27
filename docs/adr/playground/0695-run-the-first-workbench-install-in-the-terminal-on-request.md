# ADR 0695: Run the first Workbench install in the terminal on request

Status: Accepted
Date: 2026-12

## Context

Core `openProject` normally installs before a host can attach to the run terminal.
A host showing the install needs its live output and a way to interrupt it.

## Decision

Registry `packageAcquisition.installOnRun: true` lets a newly promoted core project
use the owner's first-materialization decision. Only a pending install prefixes the
runtime command with `npm install &&`. The terminal carries the command's own output.
A whole-project `npm install` or `npm ci` in a project terminal clears pending
work after npm finishes its enabled scripts (ADR-0649). Adding or removing
a package, installing inside a lifecycle script or linking packages for a guest
npm process leaves the decision pending. An install script's server cannot
prove runtime readiness.
Storage settles independently (ADR-0261). The latest tree at that root counts,
even when a script installed it. A refusal keeps or restores pending work.
npm may skip unchanged files. On retry the owner queues the replica's outstanding
failures in the stamp's scope without waiting for other writes. The replica captures
current entries, deletions and replaced subtrees (ADR-0682). Only the usual durability
proof promotes the stamp. A later failure leaves the next run free to retry.
A pending install alone raises no health issue.

## Consequences

- The definition, storage identity and install stamp stay independent of this option.
  Reopening even before the first run uses the saved-project restore rules of ADR-0635.
- An interrupted or failed install leaves the next run free to retry. A host must close
  the old run before starting another.
- Original npm keeps its per-run install. In fallback mode rifty handles installs.
  Snapshot-only refuses the option. Playground keeps its own materialization plan.
