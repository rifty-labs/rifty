---
area: shell
status: draft
title: git ls-remote --for-push is no option of git, and fails on a server that speaks protocol 2
created: 2026-12-24
why: the terminal takes an option git refuses, and `lsRemote({ forPush })` never answers from `git http-backend`
sources: ["host git 2.53.0 beside the facade on `git http-backend`; isomorphic-git 1.38.5 and 1.45.16 alike"]
code: [packages/git/src/git.ts, packages/shell/src/commands/git.ts]
---

## Context

- git 2.53.0: `git ls-remote --for-push <url>` → ``error: unknown option `for-push'`` with the usage,
  status 129. rifty takes it.
- `lsRemote({ url, forPush: true })` asks `info/refs?service=git-receive-pack` with
  `Git-Protocol: version=2` and rejects: `ParseError: Expected "# service=git-receive-pack\n" but
  received "<oid> refs/heads/main…"`. git itself, for a push, sends no `Git-Protocol` there.
- `listServerRefs({ forPush: true, protocolVersion: 1 })` of isomorphic-git lists the refs from the same
  server; `git push --tags` without tags asks so already.
