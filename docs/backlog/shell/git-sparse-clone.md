---
area: shell
status: draft
title: Git template generators requesting blob filters and sparse checkout
created: 2026-12-29
why: a new shadcn project can require a Git checkout even if the host proxies archives
sources: [create-turbo 2.11.18 dist/cli.js, giget 3.3.2 dist/_chunks/giget.mjs, shadcn 4.24.1 dist/index.js, Git 2.53.0 and 2.56.1]
code: [packages/shell/src/commands/_git-clone.ts, packages/git/src/clone.ts, packages/git/src/fs-adapter.ts]
---

## Context

[Git limits](../../public/compat/git.md). Deferred. A browser needs a trusted smart HTTP
proxy to clone from GitHub. Revisit when that route works and a generator still needs
Git despite an archive proxy. Check shadcn first.

- create-turbo (cli.js:147) tries `git clone --filter=blob:none --no-checkout --depth 1 --sparse https://github.com/vercel/turborepo.git tmp`,
  then `git sparse-checkout set examples/basic` and `git checkout` from tmp.
  After `git.clone.filter` it tries codeload. Without COI `child_process.execFileSync` fails before Git.
- giget (giget.mjs:173–214,238–245,450–477) with a +git subdirectory also asks for
  `--progress` and optionally `--branch`. A version can trigger another fetch, then the
  same sparse step. Only a cached archive rescues it. Ordinary github: uses an archive directly.
- shadcn (index.js:2,8–10,88–91,114) scaffolds a new project without package.json
  via init/create or add, including interactive selection. Existing project init skips this.
  Unless SHADCN_TEMPLATE_DIR supplies the files, the Git scaffolder runs
  `git clone --depth 1 --filter=blob:none --sparse https://github.com/shadcn-ui/ui.git tmp`,
  then `git -C tmp sparse-checkout set templates/next-app` for Next. No archive fallback.
  Other templates choose other directories. Laravel uses its own scaffolder.
  At 00d00f6a an unfiltered shadcn-ui/ui clone with --depth 1 --no-checkout
  and no sparse option transferred 17,824,840 B in 12.14 s.

Git 2.53.0, GitHub protocol v2 through a local forwarding proxy, response body bytes
including ref discovery. The Turborepo pair below used the same tip and sparse selection. One timed run each. Turborepo b4f44c63 fetched 65,089,950 B in 22.49 s without the
filter, 723,142 + 493,407 B in 2.69 s with it. The second fetch asked for 86 blob IDs.
Both produced 104 files, with 10,452 other paths marked skip-worktree. For a full
checkout of the tip, removing the filter barely changes a shallow download.

| Repository | depth 1, all blobs / filtered | Full history, all blobs / filtered |
|---|---:|---:|
| vitesse-lite 0b352977 | 97,450 / 97,731 | 1,682,127 / 189,215 |
| eleventy-base-blog 8c6a4447 | 173,340 / 173,587 | 750,840 / 497,277 |
| commander.js 6d7d1143 | 261,742 / 263,224 | 4,271,666 / 1,326,553 |

On a file:// remote with uploadpack.allowFilter off, both Git versions warn
`filtering not recognized by server, ignoring`, exit 0 and keep promisor metadata
(repository format 1, remote.origin.promisor, remote.origin.partialclonefilter,
.promisor next to the pack, no extensions.partialClone). With filtering, offline
`git show HEAD~:file` for an unfetched older blob fails with 128.

## Question

Can a partial clone stay usable by native Git before and after a cone change,
including offline status, cancellation and a truncated response? After clone -n
and sparse-checkout set, Git had no index until checkout. Its v3 index then
distinguished skipped paths from deleted files. rifty refuses v3, including
an index made by add -N. isomorphic-git 1.45.16 fetch exposes neither a blob
filter nor a list of object IDs to request together.
