---
area: npm-client
status: draft
title: "`npm install --no-save <package>` is refused"
created: 2026-12-27
why: "guides and scripts add a package for one run with `--no-save`; rifty exits 1 and installs nothing"
user_story: As a developer, I want `npm install --no-save <package>` to install the package and leave `package.json` alone as in Node, but today it exits 1
sources: [docs/public/compat/package-tooling.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench"]
code: [packages/workbench/src/glue/npm-shell-command.ts]
---

## Context

Node v24.16.0, npm 11.21.3, `package.json` `{"name":"x","private":true}`:
`npm install --no-save is-number@7.0.0` prints `added 1 package`, exit 0; `package.json` is unchanged,
no `package-lock.json` is made, `node_modules/is-number` is there.

rifty, `npm install --no-save @next/swc-wasm-nodejs@16.5.3` in a Next 16 project; the same with
`--no-save --force` and two packages:

```
npm: flag '--no-save' not supported (M9 scope)
```

exit 1 (`installFlagKind` → `unknown`). The words name an internal milestone, not the gap.
`npm uninstall --no-save` is refused too (compat).

Dedup: `npm-client/omit-development-packages` is about other flags; no item, traps or §Declined concepts match.
