---
area: npm-client
status: draft
title: There is no `corepack` command
created: 2026-12-27
why: "a project that pins its package manager in `packageManager` starts with `corepack enable`, which Node 24 ships; rifty answers `command not found`"
user_story: As a developer whose project pins pnpm in `packageManager`, I want `corepack enable` and then `pnpm install` to work as in Node, but today the first command is not found
sources: [docs/public/compat/package-tooling.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench"]
---

## Context

`package.json`: `{"name":"root","private":true,"packageManager":"pnpm@11.5.2"}`.

| Command | Node v24.16.0 (corepack 0.35.0) | rifty |
|---|---|---|
| `corepack enable` | exit 0; puts `pnpm`, `pnpx`, `yarn`, `yarnpkg` beside itself | exit 127, `corepack: command not found` |

Not measured: what `pnpm install` through corepack needs next. Other ways to the same tools:
`npx -y pnpm@11 install` works (11.29.1); `npm i -g pnpm` only with the original npm
(`npm-client/npm-global-install`).

Dedup: the word is in no item, ADR, trap or compat row.

## Question

What answers `corepack`, and which of its commands do projects need beyond `enable`?
