---
area: shell
status: draft
title: A git request the server fails ends with another status and text than git's
created: 2026-12-24
why: a script tells a failed `git push` (1) from a wrong call (128); the text names no cause git names
sources: ["host git 2.53.0 beside the terminal on `git http-backend`, login review"]
code: [packages/shell/src/commands/_git-merge.ts, packages/git/src/git.ts]
---

## Context

| Server | Command | git 2.53.0 | rifty |
|---|---|---|---|
| 500 or 401 to the `POST` alone | `pull origin main`, `push origin main:x` | status 1 | status 128 |
| the same | `fetch`, `clone` | status 128, `error: RPC failed; HTTP 500 …` (or `401`) + a `fatal:` line | status 128, `HTTP Error: 500 Internal Server Error` (or `401 Unauthorized`) |
| 401 | `ls-remote http://me@host/r.git`, no terminal to ask | `fatal: could not read Password for 'http://me@host': terminal prompts disabled` | `fatal: Authentication failed for 'http://host/r.git/'` |
| 401 | `ls-remote http://host/r.git`, no terminal to ask | `fatal: could not read Username for 'http://host': terminal prompts disabled` | `HTTP Error: 401 Unauthorized` |

A login the server refused, both halves of it given, is told as by git already (`git-login-refused.integration.test.ts`).
