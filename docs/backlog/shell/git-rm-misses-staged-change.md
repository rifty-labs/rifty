---
area: shell
status: draft
title: git rm takes a staged change git refuses to lose where only the type or a submodule's commit changed
created: 2027-01-01
why: "`git rm f` of a file staged as a link whose target is its old text, and `git rm --cached s` of a submodule staged at another commit with a plain directory with a file in its place, exit 0 where git 2.53.0 refuses with 1"
sources: ["audit 2026-12-29 A09", docs/backlog/shell/reference/git-audit-2026-12-29/a09.mts]
code: [packages/shell/src/commands/_git-rm.ts, packages/git/src/status.ts]
---

## Context

Audit 2026-12-29 A09, S4. Silent. Both states staged by the host's git in the script; rifty's `add -A` does not stage the
change of type (below); that its `add` stages no submodule's commit is the audit's, not checked here.

| case | git 2.53.0 | rifty |
|---|---|---|
| `f` held `target` in HEAD, now a link to `target`, staged; `git rm f` | `the following file has changes staged in the index`, exit 1; index and link stay | `rm 'f'`, exit 0; entry and link gone |
| submodule `s` at `111…` in HEAD, staged at `222…`, a plain directory with a file at `s`; `git rm --cached s` | `staged content different from both the file and the HEAD`, exit 1 | `rm 's'`, exit 0; the entry and `222…` gone |

The same answers, same script: the reverse (`f` a link to `target` in HEAD, staged as a file with the text `target`), and
`rm --cached s` of a submodule staged and not in HEAD, a plain directory with a file at `s`.

What goes, in the table: the link (its text is `f` in HEAD) or the staged commit id of the submodule. Controls, same script: a link to
`other` staged over `f`, and `rm --cached s` of a submodule as in HEAD, as in git.

Beside it, same script: `status -s` git `T  f`, rifty nothing; after `f` became such a link, `add -A` stages `120000` in
git, keeps `100644` in rifty (also `shell/git-status-other-forms`).

`reference/git-audit-2026-12-29/a09.mts`, output `a09.txt` (git 2.53.0, Node v24.16.0, main `45f45b5e25`). Where:
`rmLoss`, `packages/shell/src/commands/_git-rm.ts`, from the entries of `packages/git/src/status.ts`.
