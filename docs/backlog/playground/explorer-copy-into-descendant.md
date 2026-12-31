---
area: playground
status: draft
title: Explorer copy-paste of a folder into its own descendant never ends
created: 2026-12-30
why: Copy /src then Paste on /src/lib grows /src/lib/src/lib/… without end, keeps the explorer busy and writes each level to the project's storage; a reload stops it, the nested folder then has to be deleted by hand
user_story: As a Playground user, I want to copy a folder into one of its subfolders, but today the paste never finishes and fills the tree with nested copies
sources: [H04, apps/playground/src/glue/file-manager-clipboard.test.ts]
code: [apps/playground/src/glue/file-manager-clipboard.ts, apps/playground/src/adapters/playground-project-view.ts, apps/playground/src/glue/file-manager-clipboard.test.ts]
---

## Context

- Same root as H04 (paste of a folder on itself, refused since that fix): `copy` in
  `playground-project-view.ts` walks the live mirror while writing, so it finds the copy it just
  made under the source and copies that too.
- H04 refuses copy only for `source === targetDir`; `file-manager-clipboard.ts` comment points here.
- Repro: harness of `apps/playground/src/glue/file-manager-clipboard.fault.test.ts` (real
  `planClipboardPaste`, `runClipboardActions`, mutations, mirror, ProjectFiles, commit coordinator,
  SnapshotFs, owner authority on Memory VFS; test bound 64 owner commits), `copyPaste('/src',
  '/src/lib')` → stops at the bound with `ProjectFileOperationError: mkdir /src/lib/src/lib/…/src
  failed`, depth 66, 68 entries. A bound of N gives depth N+2: growth stops only at the bound.
- Pinned as allowed: `file-manager-clipboard.test.ts:73-77` ("Copy into a subtree is allowed",
  expects the plan `/workspace/src` → `/workspace/src/util/src`).
- Real tools:
  - GNU cp 9.7, `mkdir -p d/sub; echo x > d/f; cp -r d d/sub` → `cp: cannot copy a directory,
    'd', into itself, 'd/sub/d'`, exit 1, after a partial copy (`d/sub/d/sub` made, `d/sub/d/f`
    not).
  - VS Code `src/vs/workbench/contrib/files/browser/fileActions.ts` (main, read 2026-12-30): paste
    into a descendant, copy and cut alike → `File to paste is an ancestor of the destination
    folder`; paste on the folder itself → a copy beside it in the parent.
- Carriers: refusal = `intoItself` for copy becomes `isSelfOrSubtreePath`
  (`file-manager-clipboard.ts`) and the pinned row is rewritten; a finite copy = `copy` walks the
  source as it was before the first write (`playground-project-view.ts`).

## Question

Copy into a descendant, observable result: refused with the reason before anything is written
(as Cut and H04 do; VS Code refuses up front, cp errors with exit 1 after a partial copy), or
allowed and finite (`/src/lib/src` holds `/src` as it was before the paste: `main.ts`,
`lib/util.ts`, no further nesting)? Refusal rewrites `file-manager-clipboard.test.ts:73-77`;
that row (and the comment "Copy into a subtree is fine — it duplicates." H04 removed) records an
earlier choice, so it is the user's call.

## Challenge

challenge: 2026-12-30 — finding capture; no premise critic (README §Challenge)
