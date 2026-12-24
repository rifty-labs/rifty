---
area: shell
status: draft
title: "`ls --color=BOGUS` throws instead of GNU's usage error"
created: 2026-06-08
why: loud and safe, but mis-shaped vs GNU
user_story: As a developer at the rifty shell prompt, I want `ls --color=BOGUS` to report a GNU-style usage error (exit 2), but today it throws `NotImplementedError` instead.
sources: [Q-2026-06-07-412]
---

## Context

`ls --color=WHEN` with an invalid WHEN writes a GNU-style stderr line, then throws `NotImplementedError`; GNU: usage error, exit 2.

## Options or Next

Convert it to GNU's usage error when next touching `ls`.

## Reversibility

REVERSIBLE — local error-path tweak (CHANGELOG-only).
