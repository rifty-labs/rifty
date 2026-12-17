---
area: distribution
status: draft
title: Empty npm prefix directories can survive a failed or no-op mutation
created: 2026-12-17
why: Reopening a sandbox can expose empty global directories after an operation that created nothing.
sources: [docs/adr/distribution/0612-mount-original-npm-for-opted-in-no-coi-project-commands.md]
code: [packages/runtime-js/src/host.ts, packages/runtime-js/src/host-fs-recovery.ts, packages/workbench/src/workers/no-coi-project-fs.ts, packages/workbench/src/workers/npm-image.ts, packages/vfs/src/opfs-sync.ts]
---

## Context

#844 review, original npm with an initially virtual prefix. ❌ Two paths can record an empty prefix.

- In a memory sandbox, mount npm, then call `project.fs.mkdir('/usr/local/bin', { recursive: true })` on a project rooted at `/`. The Worker leaves the store unchanged. The host adds ancestors to the restart image on a successful mkdir.
- With OPFS, copy an ordinary project file to `/usr/local/bin/x.crswap`. The missing parent check precedes the reserved suffix check. The mount backs the parent and retries before the write fails with EINVAL.

Distribution owner, next change to npm prefix persistence. Check the underlying tree after restart. Existing command snapshot transfer work covers cost only.
