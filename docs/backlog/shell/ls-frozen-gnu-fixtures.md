---
area: shell
status: draft
title: "`ls --color` / `ls -l` not byte-fixtured against GNU"
created: 2026-06-08
why: ADR-0093(b) wants frozen-GNU golden fixtures as the oracle for ls/grep/find; two `ls` forms ride structural asserts
user_story: As a rifty contributor, I want `ls --color` and `ls -l` checked against real GNU like the rest of `ls`, `grep` and `find` already are, but today they are only asserted by shape.
sources: [Q-2026-06-07-411, adr/shell/0093-shell-command-parity-harness.md, adr/runtime-js/0050-no-symlink-fs-realpath-fs-lstat-semantics.md]
code: [packages/shell/fixtures/ls/]
---

## Context

Landed: `ls` byte-frozen vs gls (GNU coreutils 9.7) for default/-a/-A/-1/-r (`packages/shell/fixtures/ls/`); `grep` vs GNU grep 3.12, `find` vs GNU findutils 4.10 (`packages/shell/fixtures/{grep,find}/`). NOT fixtured: (1) ls --color — gls emits leading `ESC[0m` + zero-padded `01;34` vs our `ESC[1;34m`, structural assert only; (2) ls -l metadata — fixed placeholders per ADR-0050 (no real perms), regex only.

## Options or Next

ls --color/-l stay structural unless real SGR-LS_COLORS / perms land.

## Reversibility

REVERSIBLE — test infra (CHANGELOG-only).
