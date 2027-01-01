---
area: npm-client
status: draft
title: An install cancelled before its lock puts the tree back without the launcher it took away
created: 2027-01-01
why: Ctrl-C between the last install script and the lock restores `node_modules`, but a launcher that install had dropped stays gone — a command that worked before does not run until the next `npm install`
sources: [docs/backlog/npm-client/reference/cancelled-install-loses-a-launcher/probe.mts, docs/backlog/npm-client/reference/cancelled-install-loses-a-launcher/probe.out]
code: [packages/npm-client/src/installer.ts, packages/npm-client/src/installed-tree-undo.ts]
---

## Context

Found by the review of PR #2324 (audit item D07), which does not change it: the probe prints the same over main
(821a0b47a4) and over that PR. `zz-tool` is installed, `.bin/tool` runs it. An optional package that needs `aa-tool`
(it has `tool` too, and is first by path) is added, and its `preinstall` fails. The holder of `.bin/tool`, npm 11.21.3 and
rifty, Node v24.16.0:

| cancelled | npm | rifty |
|---|---|---|
| in another package's script | `zz-tool` | `zz-tool` |
| the same, the optional package failed in `postinstall` | `aa-tool` | `zz-tool` |
| after the scripts, before the lock | none | **none** |
| the same, the optional package failed in `postinstall` | none | `zz-tool` |

The cancelled install is rejected with the reason of the cancel in every row; nothing says that the command is gone.
`npm install` after `package.json` is put back links `zz-tool` again, in both. With the optional package left in, the
next install ends without a launcher, in both (`launcher-of-a-failed-optional-claimant`).

npm does not undo an install past its scripts ("the install completed and can't be safely recovered at this point",
arborist `reify.js`): without the launcher its tree is that of the finished install, so rifty is no worse
than npm in the bold cell. What breaks there is rifty's own promise: "where some ran, the tree goes back"
(`installer.ts`), the row `of an install cancelled just before its lock leave everything as it was`
(`install-scripts.contract.test.ts`). The launcher of a claimant that went in `preinstall` is removed past
`changes`, which alone knows what to put back; one that went later was moved aside when it was linked, and comes back.

Reproduction: `pnpm exec tsx docs/backlog/npm-client/reference/cancelled-install-loses-a-launcher/probe.mts`, `TMPDIR` set.
