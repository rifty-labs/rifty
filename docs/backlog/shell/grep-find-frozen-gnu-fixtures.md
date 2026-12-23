---
area: shell
status: draft
title: find frozen-GNU byte-fixtures deferred; ls --color/-l not byte-fixtured
created: 2026-06-08
why: ADR-0093(b) wants frozen-GNU golden fixtures as the oracle for ls/grep/find; find rides hand-asserted conformance tests
user_story: As a rifty contributor, I want `find` output checked against real GNU like `ls` and `grep` already are, but today it rides hand-asserted conformance tests, no golden oracle.
sources: [Q-2026-06-07-411, adr/shell/0093-shell-command-parity-harness.md, adr/runtime-js/0050-no-symlink-fs-realpath-fs-lstat-semantics.md]
code: [packages/shell/fixtures/ls/]
---

## Context

Landed: `ls` byte-frozen vs gls (GNU coreutils 9.7) for default/-a/-A/-1/-r (`packages/shell/fixtures/ls/`); `grep` vs GNU grep 3.12 (`packages/shell/fixtures/grep/`). NOT fixtured (recorded, no silent cap): (1) find → 12 conformance tests; (2) ls --color — gls emits leading `ESC[0m` + zero-padded `01;34` vs our `ESC[1;34m`, structural assert only; (3) ls -l metadata — fixed placeholders per ADR-0050 (no real perms), regex only.

## Options or Next

Record find as `packages/shell/fixtures/grep/capture.mjs` does (Linux, GNU findutils, `LC_ALL=C.UTF-8`). ls --color/-l stay structural unless real SGR-LS_COLORS / perms land.

## Reversibility

REVERSIBLE — test infra (CHANGELOG-only).
