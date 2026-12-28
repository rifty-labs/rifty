---
area: shell
status: draft
title: Filter stdin with cut and tr
created: 2026-06-13
why: The shell has pipes and input redirects but lacks cut and tr.
user_story: As a developer I want to select fields with cut and translate bytes with tr in pipelines.
sources: [ADR-0089]
code: [packages/shell/src/types.ts, packages/shell/src/commands/_shared.ts, packages/shell/src/commands/_records.ts]
---

## Context

`cat`, `grep`, `wc`, `head`, `tail`, `sort` and `uniq` read connected stdin.
`sort` orders all records together. `uniq` reads across chunks and keeps adjacent runs
(`packages/shell/tests/sort-uniq.test.ts`).

## Options or Next

Check `printf 'a:b\nc:d\n' | cut -d: -f2 | tr a-z A-Z` and `tr -d x < f` against GNU tools,
including bytes outside UTF-8.
Refused forms of the built ones worth adding first: `sort -k2 -n`, `-t`, `-h`, `-V`, `-f`, `-o`; `uniq -i`, `-f`.

## Reversibility

REVERSIBLE — commands over the existing CommandContext (ADR-0088).
