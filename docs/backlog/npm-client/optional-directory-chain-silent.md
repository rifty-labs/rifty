---
area: npm-client
status: draft
title: What an optional `file:` directory needs through another directory is left out without a word
created: 2027-01-01
why: npm installs the package and runs its script; rifty installs without it, exit 0, and no warning names it, so the first sign is `Cannot find module`
sources: [docs/backlog/npm-client/reference/optional-directory-chain/probe.mts, docs/backlog/npm-client/reference/optional-directory-chain/main.txt, docs/backlog/npm-client/reference/optional-directory-chain/a91bbb15e7.txt, docs/public/compat/package-tooling.md]
code: [packages/npm-client/src/install-packages.ts]
---

## Context

Third review round of PR #2316, S4. The project has `optionalDependencies: {"a": "file:a"}`; `a` needs `file:../b`; `b`
needs a package with an install script (where nobody runs scripts), or one whose registry key is not sent (the terminal
too). The same when `b` needs `a` back. Needed by `a` itself, the package is told of since PR #2316.

`pnpm exec tsx docs/backlog/npm-client/reference/optional-directory-chain/probe.mts`, Node v24.16.0, Linux x64, npm
11.21.3. `main.txt`: the sources of npm-client as on `main` cc1d7341bc; `a91bbb15e7.txt`: the PR.

| `post` has a `postinstall` | npm | `main`, nobody runs scripts | PR #2316 |
|---|---|---|---|
| `a -> post` | there, script ran | absent, no word | absent, one warning |
| `a -> b -> post` | there, script ran | absent, no word | absent, no word |
| `a <-> b -> post` | there, script ran | absent, no word | absent, no word |

With `@acme/secret` and a key in `.npmrc` in place of `post`, `npm install` in the terminal: npm installs it, rifty ends
with exit 0, the package absent, and warns in the first row alone (on `main` in none).

Why: the links to directories stay in the tree, so the search for the reason (`omissionOf`) ends at `a`.

## Tried

Not reviewed: one condition in `omissionOf` (`way.diff`) closes the chain, the ring and the key in the probe (`way.txt`).

## Beside it

Other differences of directories: `linked-directory-gaps.md`. An optional package with `os`: `optional-os-key-not-sent.md`.
