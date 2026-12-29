---
area: shell
status: draft
title: "Which missing commands block scripts and terminal sessions?"
created: 2026-12-29
why: "Build scripts use external commands missing from the guest PATH."
sources: [docs/public/compat/shell.md, ~/rifty-manager/evidence/small-commands/calls.tsv, ~/rifty-manager/evidence/small-commands/names.tsv]
code: [packages/shell/src/command-names.ts]
---

## Question

Which commands unblock a project or a person or agent working in the terminal?

2026-12-29, 34 shell files plus 30 repositories (26 more shell files and 802 npm scripts).
Static call sites, including substitutions. No matches in other shell backlog items for these external commands.

- `diff -u` ×1 (Bun, also needs process substitution).
- `rg` ×5 (Bun, Biome).
- BSD `md5 -q` ×2 (Expo). `yes`, `bc`, `lsof`, `sysctl`, `nc`, `cygpath`, `open`, `pbcopy`, `rsync` ×1 each.
- `tee`, `rmdir`, `stat` ×0 each. Check demand from people and agents in the terminal during the agent survey.
- Shell builtins — `pushd` and `popd` ×3 each (see [bash-program](bash-program.md)), `getopts`, `shopt`, `mapfile` ×1 each.
