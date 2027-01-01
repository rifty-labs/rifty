---
area: toolchain-build
status: draft
title: The empty-input-list fallback of check:third-party-notices is green for code shaped like an esbuild helper
created: 2027-01-01
why: The gate promises that a packed JS file with code and an empty input list is red; code in these forms passes, so its inputs' licenses would go unread.
sources: [PR #2285, docs/public/publishing.md]
code: [tools/checks/third-party-notices.mjs, tools/checks/third-party-notices.test.ts]
---

## Context

`hasCode` has no JS parser: comments and re-exports are cut by regex, the rest is split at `;` and `,`
outside brackets, and a top-level `var __x = …` counts as esbuild's helper. Green on PR #2285's checker,
2027-01-01, Node 24.16.0 (on `d101a54252` too), each the whole file with an empty list:

| Form | File text |
|---|---|
| code inside the value | `var __x = (() => { real(); })();` |
| a name that looks like a helper's | `var __myCode = () => real();` |
| a bracket in a string (regex, template alike) of an own `__` variable, closed in any later string | `var __a = "("; real(")");` |
| `//` in such a string, code on the same line | `var __a = "http://x"; real();` |
| `/*` in such a string | `var __a = "/*"; real(); var __b = "*/";` |
| no `;` after the value | `var __a = 1⏎real();` (`⏎` = newline) |

Main's checker (`d101a54252`) split before any `var`, so two variants were red there and are green now:
`var __x = (() => { f(); var c = real(); })();` and `var __a = "("; var c = real(); var __b = ")";`. The same
split made it red on esbuild's own `__async` and `__using`, whose bodies hold `; var`.

Repro, from the repo root; `real();` alone is red, the rows above print `[]`:

```sh
node --input-type=module -e '
const { checkPackage } = await import(process.cwd() + "/tools/checks/third-party-notices.mjs");
const text = "var __myCode = () => real();";
console.log(checkPackage({ root: process.cwd(), dir: "pkg", name: "pkg", packed: ["dist/b.js"],
  read: () => text, inputs: { "dist/b.js": [] },
  manifest: { npm: {}, generated: {}, firstParty: [] } }).violations);'
```

Reach: needs a build that loses a file's input list, and a file whose every top-level statement has one of
these forms. Not seen in a build: of the 573 packed JS files
with inputs (`pnpm build:libs`, same day), judged as if the list were lost, 568 are red; the other five hold
no code (four re-exports, the empty `support-service-worker.js`).

## Question

Is a parser worth it for a fallback that has had no real hit? A list of esbuild's helper names would close
only the second row, and be red on a helper a new esbuild adds.

Dedup: no match in `docs/backlog` (`third-party-notices`, `SPDX`, `empty input list`, `licence audit`:
`client-bundles-drops-third-party-notices`, `dependency-license-audit` — other defects),
`docs/process/traps.md`, ADR §Declined concepts.
