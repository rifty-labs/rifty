---
area: shell
status: draft
title: Field splitting of unquoted variable expansions before pathname expansion
created: 2026-12-16
why: "Treating unquoted values as one field can select a file whose name contains spaces. A glob word with unquoted field separators currently stops its pipeline."
sources: [docs/public/compat/shell.md, packages/shell/tests/glob-pathname-declared.test.ts]
code: [packages/shell/src/tokenize.ts, packages/shell/src/glob-expand.ts, packages/shell/src/shell.ts]
---

## Context

In a fresh directory with files `pa`, `b1`, `pa b1`, run `X='a b'; rm -f "p"$X*`.
GNU bash 5.2.21 / coreutils 9.4 (`LC_ALL=C`, default IFS) removes `pa` and `b1`
and keeps `pa b1`. Shell at 0bcf62071 removed only `pa b1`. #772 now refuses
with `shell.word-splitting` before any stage of the selected pipeline runs,
including `sh -c`, redirect targets and background job announcements. Earlier
pipelines keep their effects. Skipped pipelines are unchecked. Quoting the variable protects spaces. Plain `$X` still passes one field.

Owner shell. Trigger unquoted expansions with separators in any word.
Before changing plain `$X`, settle the effect on callers relying on one field.
Consider leading, trailing and repeated separators, quoted empty parts, custom
and empty IFS, and redirect ambiguity. Compat ⚠️ in `docs/public/compat/shell.md`.
No matching item in backlog titles, code owners, epic maps, traps or declined
ADRs. `shell/simple-command-plan` concerns lowering, `shell/glob-expansion`
concerns patterns after splitting.
