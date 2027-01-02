---
area: npm-client
status: draft
title: "With COI, a write of `package.json` beside a `node_modules` link a program made to an installed tree fails with `ELINK`"
created: 2027-01-02
why: "`ELINK` is the store's signal to the link view (ADR-0596), not a Linux answer; Node writes the file"
sources: [docs/backlog/npm-client/reference/write-beside-linked-tree/probe.spec.ts, docs/backlog/npm-client/reference/write-beside-linked-tree/main.txt, docs/backlog/npm-client/reference/write-beside-linked-tree/summary.mjs, docs/adr/vfs/0596-symbolic-links-and-permission-bits-in-the-vfs.md, PR #2347]
code: [packages/workbench/src/glue/package-mutation-executor.ts, packages/workbench/src/workers/owner-vfs-authority.ts]
---

## Context

Found in the review of #2347 (E81), outside it. `<ref>` = `docs/backlog/npm-client/reference/write-beside-linked-tree`.

`probe.spec.ts` (how to run it is in `playwright.config.ts` beside it), `main` 3b44a6bb6e, 2027-01-02, Chromium. COI: the
Workbench terminal of a Vite project at `/home/project` that the open installed; a line typed there, or a `node` process it
starts. no-COI: the SDK's `project().run`. No install runs meanwhile. Each cell: a new directory, its `node_modules` a link,
then one write of `package.json` or of `other.json` beside it. `node <ref>/summary.mjs`:

```
rifty, coi, HEAD 3b44a6bb6e39bd160a12bf2a28ea5a46f56a817b, 2027-01-02: 208 cells, the file not there in 24
rifty, no-coi, HEAD 3b44a6bb6e39bd160a12bf2a28ea5a46f56a817b, 2027-01-02: 208 cells, the file not there in 52
  52 × execSync: NotImplementedError
Node v24.16.0, cp (GNU coreutils) 9.7, bash, on disk: 208 cells, the file not there in 0
```

The 24 COI cells are one shape: the directory inside the project, its link made by a `node` process (`fs.symlinkSync`),
to a `node_modules` holding the install record (the project's own, `p2` outside the project, `b` inside it; relative or
absolute link text), and the file `package.json`. Each of the four writes fails, nothing is written (`main.txt`):

- `fs.writeFileSync` by `node`: `ELINK open`;
- `cp` by `execSync` of `node`: `exit 1 cp: ELINK: /home/project/sub106/node_modules is a symbolic link to follow`;
- `cp` typed: `exit 1 cp: ELINK: /home/project/sub108/node_modules is a symbolic link to follow`;
- `>` typed: `exit 1 bash: redirect write failed: /home/project/sub110/package.json: ELINK: /home/project/sub110/node_modules is a symbolic link to follow [EREDIRECT]`.

Written in every other COI cell: the same link made by `ln -s` (the directory made by `node` or by `mkdir`), a directory
outside the project, a link to an ordinary directory, `other.json`. The record (`node_modules/.rifty-install-stamp.json`)
the link names reads the same after each of the 208. Why a link `node` made differs from one `ln -s` made: not traced.

Dedup: `vfs/link-put-after-the-walk-is-elink.md` is a link another program puts while a call walks (a race; here the
link is there before the write). `program-install-small-gaps.md` has `--prefix` through a link, no-COI. No `ELINK` in
`docs/public/compat/`; nothing in `docs/process/traps.md` or `docs/adr/README.md` §Declined concepts (searched: ELINK, link,
node_modules).

## Next

Owner npm-client (the install guard of the Workbench). Trigger: a program that links an installed `node_modules` into a
directory of the project, then writes a `package.json` there.
