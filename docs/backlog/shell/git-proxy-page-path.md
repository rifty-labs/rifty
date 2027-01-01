---
area: shell
status: draft
title: A git proxy given as a path of the page fails in the terminal with `Invalid URL` alone
created: 2027-01-01
why: "`RIFTY_GIT_CORS_PROXY=/via/ git ls-remote <url>` exits 128 with `Invalid URL`, which names neither the proxy nor the fix"
sources: ["audit 2026-12-29 A29", docs/backlog/shell/reference/git-audit-2026-12-29-b/a29.mts, docs/public/compat/git.md]
code: [packages/git/src/cors-proxy.ts, packages/net/src/http/client.ts]
---

## Context

Audit 2026-12-29 A29, S4. Loud. rifty's own setting, no git counterpart. Shell `git` on Node and Memory VFS with the
stock HTTP client, a repository of the host's `git http-backend`:

| `RIFTY_GIT_CORS_PROXY` | `ls-remote <url>` | `clone <url> <dir>` |
|---|---|---|
| `/via/`, `/via` | 128, `Invalid URL` | 128, `Cloning into '<dir>'...`, `Invalid URL`; no `<dir>` left |
| unset (control) | 0, the refs | 0 |
| `via/` (control) | 128, `cannot read the address of the git proxy: it must begin with http:// or https://, …` | the same, 128 |

The compat row `corsProxy` and its note give only an absolute address (`https://proxy.example`).
In a browser: not run. `makeGit.clone` into an empty `.git` of the caller: not checked.

`reference/git-audit-2026-12-29-b/a29.mts`, output `a29.txt` (Node v24.16.0, main `4622f9a03d`). Where: `proxyAddress`,
`packages/git/src/cors-proxy.ts` (a path of the page passes, for a caller's own `http`), `packages/net/src/http/client.ts`.
