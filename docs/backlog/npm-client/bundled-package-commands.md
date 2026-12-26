---
area: npm-client
status: draft
title: The commands of a package bundled in a tarball are not linked
created: 2026-12-24
why: npm links them into the `.bin` of the package that carries them; rifty takes commands from packages with a tarball of their own
sources: [PR #1410 review]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/linker.ts]
---

## Context

`carrier` bundles `leaf` with a `bin`: npm 11.21.3 writes `node_modules/carrier/node_modules/.bin/leaf`,
rifty writes none, also before ADR-0665. Only `carrier`'s own install scripts have that directory in
their `PATH`; `require` and the project's commands do not read it.
