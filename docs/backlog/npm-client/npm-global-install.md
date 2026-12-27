---
area: npm-client
status: draft
title: "`npm install -g` is refused when rifty's npm answers `install`"
created: 2026-12-27
why: "installation guides of command-line tools start with `npm i -g <tool>`; in the playground's npm mode it exits 1, while the original npm of mode `replace` installs globally"
user_story: As a developer following a tool's guide, I want `npm i -g <tool>` and then `<tool>` to work as in Node, but today the first command is refused
sources: [docs/public/compat/package-tooling.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench, playground npm mode `fallback`"]
code: [packages/workbench/src/glue/npm-shell-command.ts]
---

## Context

Node v24.16.0, npm 11.21.3, a prefix of its own: `npm i -g semver@7.8.4` prints `added 1 package`, exit 0;
then `semver 1.2.3` prints `1.2.3`.

rifty, `npm i -g bun`, `npm install -g yarn` (before any request):

```
npm: global installs aren't supported in the browser sandbox — install into the project instead
```

exit 1. The npm image answers only commands rifty's npm lacks, and `install` is not one.
With `npmImageMode: 'replace'` the original npm installs pnpm globally, and it survives a reopen
(compat, "Global pnpm 11.5.2"). `npx -y pnpm@11 …` works in mode `fallback`.

Dedup: no item, traps or §Declined concepts match.

## Question

In mode `fallback`, does the original npm answer `-g` (its tree is outside the project, so the
record of the project's install is not touched), or rifty's?
