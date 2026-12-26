---
area: shell
status: draft
title: "git refuses `-c` before the command"
created: 2026-12-26
why: "A setup script that passes a one-off author identity with `-c` stops before the first commit."
sources: [docs/public/compat/git.md, git 2.53.0]
code: [packages/shell/src/commands/_git-global.ts]
---

## Context

In an empty directory with no configured identity:

```sh
git init -q -b main && echo a > x && git add x && git -c user.name=a -c user.email=a@example.invalid commit -qm x && git log -1 --format=%s
```

Git 2.53.0 prints `x` (0). Shell at `226c9fa4ac` stops at the first `-c` with
`Not implemented: git.c` (128). In the Workbench Changesets run (`d6eca04747`),
the same option failed during repository setup. The subsequent `npx changeset version` exited 0.
