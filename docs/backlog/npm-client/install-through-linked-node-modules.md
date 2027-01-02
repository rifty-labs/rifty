---
area: npm-client
status: draft
title: "With COI, where `node_modules` is a link a program made to a directory, `npm install` is refused with `ELINK` and told to check the storage quota; npm removes the link and installs"
created: 2027-01-02
why: "the advice leads nowhere, `rm` and `mv` of the link are refused too, and a recursive `fs.rmSync` of it deletes the directory it leads to"
sources: [docs/backlog/npm-client/reference/install-through-linked-node-modules/probe.spec.ts, docs/backlog/npm-client/reference/install-through-linked-node-modules/main.txt, docs/backlog/npm-client/reference/install-through-linked-node-modules/npm.sh, docs/backlog/npm-client/reference/install-through-linked-node-modules/npm.txt, docs/backlog/npm-client/reference/install-through-linked-node-modules/node.txt, docs/public/compat/package-tooling.md, "PR #2392"]
code: [packages/workbench/src/glue/npm-shell-command.ts, packages/workbench/src/glue/package-mutation-executor.ts, packages/workbench/src/workers/owner-vfs-authority.ts]
---

## Context

Found in the review of #2392, not caused by it. `<ref>` = `docs/backlog/npm-client/reference/install-through-linked-node-modules`.
`probe.spec.ts` (how to run it is in its head), the product of `main` a6dc13fb0c, 2027-01-02, Chromium: a COI Workbench, a
Vite project, `node` makes `node_modules` a link (`fs.symlinkSync`) to `real`, a directory of the project, with the tree or empty.
`main.txt`, the same for both unless said:

| call | answer | after it |
|---|---|---|
| `npm install` typed | exit 1, `npm: install aborted: ELINK: /home/project/node_modules is a symbolic link to follow — cannot prove the previous install stamp was demoted; check browser storage (quota) and retry` | the link and `real` as they were |
| `rm -rf node_modules`, `mv node_modules away` typed | exit 1, `ELINK: /home/project/node_modules is a symbolic link to follow` | the same |
| `fs.unlinkSync('node_modules')` by `node` | with the tree `ENOTEMPTY: directory not empty, unlink 'node_modules'`; empty: done | with the tree the same; empty: **the link is there, `real` is gone** |
| `fs.rmSync('node_modules', { recursive: true })` by `node` | with the tree: done | with the tree: **the link is there, `real` is gone with its 13 entries**; empty: not measured, the call before had taken `real` |
| `npm install` typed after that, the link now dangling | exit 0, `npm: installed 12 package(s)` | a directory |

- Without `recursive`, with the tree, on the head of #2392 (not in `<ref>`): `ENOTEMPTY, Directory not empty: node_modules 'node_modules'`, then
  `a link, real: 13 entries`.
- The advice is wrong: storage was 37 to 55 MB of over 10 GB.
- npm 11.21.3 on Node 24.16.0 (`npm.sh`, `npm.txt`): `npm warn reify Removing non-directory <tmp>/tree/node_modules`, `added 1 package`,
  exit 0; `node_modules` a directory, what was in `real` is there.
- Node 24.16.0: `unlinkSync` and the recursive `rmSync` take the link away and leave `real` (`node.txt`: "real there: [a]", and empty "real there: []").
- No way out that keeps `real` was found among these calls.
- An open over such a link: `degraded` with the same `ELINK` on `main` before #2392, since then `healthy`; it installs nothing in either.

Not measured: a link `ln -s` made, a link out of the project, no-COI, a link of another name.

Dedup: `package-json-beside-a-linked-tree-elink.md` is a write of `package.json` beside such a link, with the install record behind it; here
the directory may be empty. `linked-directory-gaps.md` has links inside a `file:` directory. Nothing in `docs/process/traps.md`
or `docs/adr/README.md` §Declined concepts (searched: ELINK, link, node_modules).

## Next

Owner npm-client with the Workbench's install guard; the deletion behind the link first, it loses files without a word.
