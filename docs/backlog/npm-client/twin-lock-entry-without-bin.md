---
area: npm-client
status: draft
title: The lock entry of a substitution's twin is written without its `bin`
created: 2026-12-23
why: for `esbuild-wasm` and `sass` installed as a substitute (`lightningcss-wasm` has no command), rifty writes a lock entry that leaves out `bin`; once package.json asks for that package by name the entry is reused as an ordinary one, so the installer has to recover the command from the archive (`twinBin`)
sources: [PR #1045 review 2026-12-23, ADR-0343, ADR-0633]
code: [packages/npm-client/src/installer-walk.ts, packages/npm-client/src/twin-bin.ts]
---

## Context

A companion's entry keeps `bin` and only its claim is left out (ADR-0343); a twin's entry loses the field.
Written like a companion's, the entry would be npm's own and `twinBin` could go, once older locks no longer
matter. In a trial 28 contract rows that pin the lock's shape went red. Since ADR-0639 the entry is in
`rifty.packages`, or in `packages` of a lock rifty wrote from scratch; there `updateSourceLockfile`
adds `bin` once package.json asks for the twin by name.
