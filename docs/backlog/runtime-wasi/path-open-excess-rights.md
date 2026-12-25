---
area: runtime-wasi
status: draft
title: path_open clamps rights beyond the directory's own; Node refuses them
created: 2026-12-24
why: Node's node:wasi answers ENOTCAPABLE (76) to a path_open asking a base or inheriting right the directory fd cannot hand on; rifty drops the excess and opens. No known toolchain asks one
sources: [docs/public/compat/wasi.md]
code: [packages/runtime-wasi/src/syscalls/path.ts]
---

## Context

Node v24.16.0, `node:wasi`, preopen `/` (inheriting 268435455 = bits 0-27), `path_open` of an existing file:

- base `fd_read | 1 << 40` -> 76; base `fd_read`, inheriting `1 << 40` -> 76; base `fd_read` alone -> 0.
- a directory, base `1 << 28` -> 76.

rifty returns 0 for each, and `fd_fdstat_get` shows the clamped set.

## Question

Refuse as Node, or keep the clamp? ADR-0049's esbuild opens its cwd with rights copied from an fd: it
must still open.
