---
area: kernel
status: draft
title: A preview stays listed after its server ended with a killed parent
created: 2026-12-23
why: a dev runner that kills a process tree by its middle process leaves the Workbench offering a preview that no longer answers, until the outer program ends
sources: [docs/adr/kernel/0326-federated-worker-child-tree-with-separate-public-ipc-and-private-control.md]
code: [packages/kernel/src/process-manager.ts]
---

## Context

Found in the review of PR #1046, older than it: main `73a97a1fa` misses the same event.

`top` starts `mid`, `mid` starts `bridge`, `bridge` starts an http server that listens. `mid.kill('SIGKILL')`
while `top` lives on. rifty ends the whole subtree (compat `process.md`, row «`process.kill(pid, signal)`»), but
2.3 s later the Workbench still lists `/preview/<port>/`; it goes when `top` ends.

Cause, from the code: a process settled by itself reports `control:listening` with no ports; one retired with
its ancestor (`retireOwnerDescendants` → `peerFail`) does not.

## Next

RED first: the program above beside `tests/browser-unit/owner-preview-provenance.spec.ts`.
