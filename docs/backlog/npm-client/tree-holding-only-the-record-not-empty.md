---
area: npm-client
status: draft
title: "A `node_modules` emptied of all but rifty's install record is not empty without COI, and is removed as empty with COI"
created: 2027-01-02
why: "npm leaves no such file, so a program that removes what npm put there and then `rmdir`s `node_modules` or renames a directory onto it succeeds on Node; without COI it gets ENOTEMPTY, with COI the call succeeds though `readdir` lists the file"
sources: [docs/backlog/npm-client/reference/tree-holding-only-the-record/probe.spec.ts, docs/backlog/npm-client/reference/tree-holding-only-the-record/main.txt, docs/backlog/npm-client/install-record-visible-in-node-modules.md]
code: [packages/workbench/src/workers/install-claim-fs.ts, packages/workbench/src/workers/owner-vfs-authority.ts]
---

## Context

Seen in E80 step 1 (2027-01-01, a scratch test), outside E80. `<ref>` =
`docs/backlog/npm-client/reference/tree-holding-only-the-record`.

`probe.spec.ts` (how to run it is in `playwright.config.ts` beside it), `main` 3b44a6bb6e, 2027-01-02, Chromium. COI: the
Workbench terminal of a Vite project the open installed, a `node` process it starts; no-COI: the SDK's `project().run`.
Each case after a fresh `npm install`: every entry of `node_modules` but `.rifty-install-stamp.json` removed, then one
call. `main.txt`:

| After, by `node` | no-COI | COI | Node 24.16.0, the tree without that file |
|---|---|---|---|
| `readdirSync('node_modules')` | `.rifty-install-stamp.json` | `.rifty-install-stamp.json` | nothing |
| `rmdirSync('node_modules')` | `ENOTEMPTY rmdir`, `node_modules` there | `ok`, gone | `ok`, gone |
| `renameSync` of an empty directory onto it | `ENOTEMPTY rename` | `ok` | `ok` |

npm 11.21.3 makes no such file (`install-record-visible-in-node-modules.md`). Node over a `node_modules` holding one
file of that name: `ENOTEMPTY`, as no-COI. So no-COI answers as Linux for the directory it lists; COI answers as for an
empty one (which layer lets it: not traced). Typed in either tier: `rmdir` is not a command (exit 127, compat
`shell.md`), `mv -T` `NotImplementedError` (`shell.mv.-T`).

Run again on `main` 1727b2566e after #2347, 2027-01-02: the output is the same.

Dedup: `install-record-visible-in-node-modules.md` has the file seen by `readdir` and its moves and copies, not this; `refused-rename-onto-tree-drops-record.md` §Beside it has
`rmdirSync(node_modules)` with packages in it (ENOTEMPTY, the record gone, COI). Compat: `package-tooling.md` row "npm
commands beside rifty's install" says the file is there beside the packages. Nothing in `docs/process/traps.md` or
`docs/adr/README.md` §Declined concepts (searched: record, stamp, ENOTEMPTY, rmdir).

## Next

Owner npm-client, beside the Next of `install-record-visible-in-node-modules.md` (where the record lives). Trigger: a
program that removes a `node_modules` entry by entry, by what npm wrote.
