---
area: runtime-js
status: draft
title: "`node --run` reads a broken package.json to its end"
created: 2026-12-29
why: "Node stops reading at the script it was asked for; npm refuses such a file, so projects do not have one"
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/node-options/run-script.ts]
---

## Context

Node v24.16.0 reads with simdjson on demand: `{"scripts":{"a":"echo a"}` (no last brace) and a comma before the last
brace run `a`; of two scripts `a` the first runs. rifty reads with `JSON.parse`: `Can't parse <path>`, and the last runs.

## Next

Nothing until a real project has one.
