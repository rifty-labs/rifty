# ADR 0686: Run the first Workbench install in the terminal on request

Status: Accepted
Date: 2026-12

## Context

Core `openProject` normally installs before a host can attach to the run terminal.
A host showing the install needs its live output and a way to interrupt it.

## Decision

Registry `packageAcquisition.installOnRun: true` lets a newly promoted core project
use the owner's first-materialization decision. Only a pending install prefixes the
runtime command with `npm install &&`. The terminal carries the command's own output.
A successful root install, including a manual one, clears pending work before
the terminal exits. Storage settles in the background (ADR-0261). A refusal
makes the next run retry, including a lock still in memory but missing on disk.
A pending install alone raises no health issue.

## Consequences

- The definition, storage identity and install stamp stay independent of this option.
  Reopening even before the first run uses the saved-project restore rules of ADR-0635.
- An interrupted or failed install leaves the next run free to retry. A host must close
  the old run before starting another.
- Original npm keeps its per-run install. In fallback mode rifty handles installs.
  Snapshot-only refuses the option. Playground keeps its own materialization plan.
