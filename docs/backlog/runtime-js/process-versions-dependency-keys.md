---
area: runtime-js
status: draft
title: "`process.versions` lacks Node's dependency keys but `modules`, `zlib` and `openssl`"
created: 2026-12-23
why: "`process.versions` has six keys (`node`, `modules`, `v8`, `zlib`, `openssl`, `rifty`; no `openssl` in the isolate guest) where Node has 29; a program that parses another one dies of a TypeError"
user_story: As a developer, I want a program that reads a library's version to get Node's answer, but today the key is absent
sources: [docs/backlog/npm-client/reference/install-script-cases.md, ADR-0345, ADR-0026]
code: [packages/runtime-js/src/builtins/machine-identity.ts]
---

## Context

`Object.keys(process.versions)`: Node 24.16.0 has 29 (`uv`, `napi`, `undici`, …). `openssl` came
2026-12-28 for `ssh2`'s `install.js` (`/^\d+/.exec(process.versions.openssl)[0]`; ADR-0345 correction), `modules` 2026-12-29 for `spdy` (the same
ADR). No other key stopped a package seen so far.

## Question

Which other keys to answer, and with what. Rifty has some in part: `ncrypto` goes with `openssl`; `ada` 3.4.4
is in the isolate guest only (ADR-0590); of `undici` 7.25.0 the fetch classes (ADR-0541); `acorn` 8.16.0 is an
internal dependency; `sqlite` is 3.49.1 here, Node's 3.53.0 (ADR-0615). For a library rifty does not run
(`uv`, `nghttp2` …) a key claims what is not there, and its absence is a TypeError in code that never uses it.
Parity-first either way.
