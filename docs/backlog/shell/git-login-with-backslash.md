---
area: shell
status: draft
title: A backslash in the login of a git address sends the request to another host
created: 2026-12-24
why: git signs in; rifty asks a host named after the login for a path that holds the rest of the password.
sources: [git 2.53.0, isomorphic-git 1.38.5 and 1.45.16 extractAuthFromUrl, a local server that answers 401]
code: [packages/git/src/errors.ts, packages/git/src/git.ts, packages/git/tests/loud-throws.test.ts]
---

## Context

`git remote add origin http://<login>127.0.0.1:<port>/x.git`, then `fetch`. What the server gets as
the login, or the host asked instead:

| `<login>` | git | 1.38.5 | 1.45.16 |
|---|---|---|---|
| `me:s3\cret@` | `me:s3\cret` | `me:s3\cret` | host `me`, path `/cret@…` after an invalid port |
| `s3\cret:x@` | `s3\cret:x` | `s3\cret:x` | host `s3`, path `/cret:x@…` |
| `me:s3?cret@`, `me:s3#cret@` | refused, invalid port | as written | host `me` |
| `me:s3%5Ccret@` | `me:s3\cret` | `me:s3%5Ccret` | `me:s3\cret` |

1.45 reads `\` in an address as `/`, as a browser does. Given to `clone` or `lsRemote` itself,
`http://me:s3\cret@…` is refused before any request (`git.transport.unknown`); the address of a
configured remote is not checked, and `s3\cret:x@` passes the check. The errors do not show the login.
