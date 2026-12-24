---
area: shell
status: draft
title: Programs open `/dev/null` as a file
created: 2026-12-09
why: "a redirect to or from `/dev/null` works in the shell; a program that opens the path itself (`fs.createWriteStream('/dev/null')`, `cat /dev/null`, `git diff --no-index /dev/null f`) gets `ENOENT`"
sources: [docs/public/compat/shell.md]
code: [packages/shell/src/fds.ts, packages/vfs/src]
---

## Context

The shell resolves `/dev/null`, `/dev/stdin`, `/dev/stdout`, `/dev/stderr` and `/dev/fd/N` in redirects
only (`fds.ts` `deviceFd`), as bash does for the last four on a system without them. The VFS has no
`/dev`, so everything that opens the path fails, and `[ -e /dev/null ]` is 1 in a sh file.

## Question

Which device files does the VFS carry, and how do `stat`, `readdir('/')` and the OPFS store show them?
