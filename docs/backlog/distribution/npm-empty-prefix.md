---
area: distribution
status: draft
title: Original npm image availability and persistence of empty prefix directories
created: 2026-12-17
why: The opt-in mount can block unrelated commands or leave empty global directories after an operation that created nothing.
sources: [docs/adr/distribution/0612-mount-original-npm-for-opted-in-no-coi-project-commands.md]
code: [packages/runtime-js/src/host.ts, packages/runtime-js/src/host-fs-recovery.ts, packages/workbench/src/workers/no-coi-project-fs.ts, packages/workbench/src/workers/npm-image.ts, packages/workbench/src/workers/no-coi-toolchain-owner.ts, packages/workbench/src/workers/pty-server.ts, packages/vfs/src/opfs-sync.ts]
---

## Context

#844 review, original npm with an initially virtual prefix. ❌ Two paths can record an empty prefix.

- In a memory sandbox, mount npm, then call `project.fs.mkdir('/usr/local/bin', { recursive: true })` on a project rooted at `/`. The Worker leaves the store unchanged. The host adds ancestors to the restart image on a successful mkdir.
- With OPFS, copy an ordinary project file to `/usr/local/bin/x.crswap`. The missing parent check precedes the reserved suffix check. The mount backs the parent and retries before the write fails with EINVAL.

Distribution owner, next change to npm prefix persistence. Check the underlying tree after restart. Existing command snapshot transfer work covers cost only.

## Image availability

Trigger — **before original npm becomes the default**. Distribution owner. ADR-0612
requires the verified image before the first command in each Worker. Workbench
also prepares it for completion. In Chromium at `f774723a3`, create
`sub/README.md` in a new opted-in project. Intercept the image, then run
these commands in order. Elapsed milliseconds include cold startup on the first row. These are single observations.

| Command and injected response | no-COI SDK | Workbench | Image error |
| --- | ---: | ---: | --- |
| `ls`, HTTP 404 | 1830 | 79 | HTTP 404 |
| `cd sub`, disconnected | 22 | 34 | Failed to fetch |
| `ls`, no headers | 10007 | 10025 | AbortError |

Neither host ran the commands or emitted output. The SDK returned `failed`,
Workbench rejected `run.exited`. A subsequent `npm --version` got a 404, then
retried successfully with the real asset and printed `11.21.3`. `pwd` confirmed
the failed `cd` left the working directory unchanged. The SDK replaced its
Worker after npm exited, so `pwd` fetched the image again.

Checking only the command name misses `ls /usr/local/bin`, a symlink to npm,
glob expansion, PATH lookup and synchronous reads inside an arbitrary Node
script. Replaying a command after discovering such a read could repeat writes.
