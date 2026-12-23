---
area: runtime-js
status: draft
title: "`node -e` source's `import()` goes to the host's loader"
created: 2026-12-23
why: the source of `node -e` is evaluated as it is, so its `import()` is the browser's own; in the Workbench it loads nothing and the program ends with exit 0 and no message
user_story: As a developer typing `node -e "import('./m.mjs').then(…)"` in the Workbench terminal, I want the module, but today nothing prints and the exit code is 0.
sources: [ADR-0557, PR #1042 review]
code: [packages/runtime-js/src/module-loader/loader.ts]
---

## Context

Chromium, Workbench terminal, 2026-12-23: `node -e "import('node:fs').then((m) => console.log(typeof
m.readFileSync))"` prints nothing, exit 0 (Node v24.16.0: `function`). `runNodeEvalScript` routes the
`import()` of an eval Worker's source through the loader; the same rewrite on `-e` made that line and a
relative one print Node's output there.

## Question

The isolate host runs the same code and declares `import()` in `-e` a gap that ends the run (ADR-0557 §5;
compat isolate-host.md, `limits.test.ts`, `require-esm.test.ts`, corpus `dynamic-import`). Serve it there
too (amend the ADR) or route by host?

## Next

RED first: a `node -e` line in a browser-unit spec.
