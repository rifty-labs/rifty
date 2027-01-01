---
area: toolchain-build
status: draft
title: The empty-input-list fallback of check:third-party-notices passes code behind an esbuild helper and is red on some helpers alone
created: 2027-01-01
why: A packed JS file with code and an empty input list must be red, because nobody saw its inputs' licenses; behind one esbuild helper such code passes.
sources: [PR #1588, PR #2285, docs/public/publishing.md]
code: [tools/checks/third-party-notices.mjs, tools/checks/third-party-notices.test.ts]
---

## Context

Measured 2027-01-01 on main's checker (unchanged since `d101a54252`), Node 24.16.0, esbuild 0.28.0 (direct
builds) and 0.27.7 (tsup's). Repros, from the repo root, in `reference/notices-empty-input-list-fallback/`; each
compares three checkers: main, the attempt, and the attempt with a name list (below). They read the
attempt from git: `git fetch origin t3/g06-kept-aside` first.

```sh
R=docs/backlog/toolchain-build/reference/notices-empty-input-list-fallback
node $R/forms.mjs     # texts with code: red is right
node $R/helpers.mjs   # esbuild's helpers alone: green is right
pnpm build:libs && node $R/build.mjs   # the packed files
```

Reach of the passes: a build must lose the input list of a file with code. The reds need no loss: esbuild gives a
shared chunk of helpers alone an empty list. Today neither happens: the full check exits 0, all 103 packed JS files
with an empty list are green. The main check, license tags in the inputs and in
the packed files, does not use `hasCode`. The 573 packed JS files with inputs, judged as if their lists were
lost: 568 red; the five green ones hold no code (four re-export chunks, `support-service-worker.js` of 0 bytes).

`hasCode` cuts comments and re-exports by regex, then splits only at a `;` before `var`; a part that starts
`var __x =` counts as a helper.

**Code it passes** (`forms.mjs`):
- after one helper: a function, `const`, `let`, class, call, IIFE, `export const`, `export default`;
- real esbuild output: a second pass with `minifySyntax` merges code into the helpers' `var`;
- code shaped like a helper: inside the value of `var __x = …`, under a name such as `__myCode`, after a value with
  no `;`, after a bracket or `//` in a string, between `/*` and `*/` in strings or import paths.

**Helpers it is red on** (`helpers.mjs`): 72 of the 248 distinct helper sets, on both esbuild versions; alone,
`__async`, `__using`, `__callDispose` and `__decorateElement`: their bodies hold `; var`. The last
line per version is a shared chunk with `__async` from a sound build (`splitting`, target `es2015`): empty list, red on
main. This repo's build emits no such chunk.

## Attempt, not merged

Branch `t3/g06-kept-aside` (`3fc9dbcff5`): split at `;` and `,` outside brackets, every declared name `__x`. Red on the
first two groups above, green on all 248 sets. Price: two forms of real esbuild output with code are red on
main and green there (`forms.mjs`, both versions):
- an IIFE with `globalName: '__lib'`;
- a source whose own top-level names start with `__`, with `; var` in a function body.

Closed for that price: the repair would trade one unseen form for another.

## Question

Is a list of esbuild's helper names instead of `__\w+` worth its price? In the repros (third column) it is red on
every text with code but two: code under a helper's own name (`var __defProp = (() => { real(); })();`) and code
between `/*` and `*/` in import paths. It is green on all 248 sets and the 103 files. Its price: red on
a helper a new esbuild adds; the check runs in CI's `build` job.
Not checked: another esbuild version, helpers the 248 sets do not hold, the list inside the checker with its tests.

Dedup: no record of this defect. Searched `third-party-notices`, `SPDX`, `empty input list`, `licence audit`; the
matches are other defects: `client-bundles-drops-third-party-notices`, `packed-tarball-registry-host-guard`,
`dependency-license-audit`, a `node-streams-as-in-node` reference, trap `no-coi-bench-dist-rebuilt`. None in ADR
§Declined concepts.
