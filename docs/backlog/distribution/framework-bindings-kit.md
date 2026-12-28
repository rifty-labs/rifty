---
area: distribution
status: draft
title: EPIC D residual — vue bindings, <RiftyIDE/>, default theme
created: 2026-06-08
why: the ready-solution tail of the bindings ladder after react was carved out — one-tag <RiftyIDE/>, vue atoms, an optional default theme — deferred until a real consumer pulls each
user_story: As a dev on Vue (or one who wants a one-tag IDE), I want `@riftydev/vue` atoms or `<RiftyIDE/>` with a default layout/theme, but today only the react atoms track exists.
sources: [DD-3, DD-4, EPIC D]
---

## Context

The [React components](../../public/embedding.md) and these remaining options share ADR-0263 Workbench project-session handles.

## Options / Next

- `<RiftyIDE/>` default-layout wrapper over the react atoms — lazy one-tag path (S).
- Default theme pack over the DD-4 CSS-vars contract (S).
- `@riftydev/vue` atoms over the same workbench (L) — pull only when a real Vue consumer shows up.
- TS language service integration in the embedded editor (squiggles/hover/defs via the owner-spawn relay).

## Reversibility

IRREVERSIBLE per track: each new binding package/public surface gets its own ADR at start (DD-4 theming contract already pre-resolved). Gate: `@riftydev/react` shipped + a concrete puller per track.
