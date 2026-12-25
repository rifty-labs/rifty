---
area: npm-client
status: draft
title: "The shell's `npm` draws no progress spinner on a terminal"
created: 2026-09-24
why: on a terminal npm draws a spinner on stderr while it works outside a script; rifty's shell `npm` draws none, so a terminal transcript differs
sources: [docs/public/compat/package-tooling.md]
code: [packages/workbench/src/glue/npm-scripts.ts, tests/browser-unit/sh-script-files.spec.ts]
---

## Context

npm 11.21.3 `lib/utils/display.js`, Progress.dots: a frame on stderr after 200 ms, the next every
80 ms, each erased by `\x1b[1G\x1b[0K`; off under CI, `TERM=dumb` or a stream that is not a terminal.
`tests/browser-unit/sh-script-files.spec.ts` drops npm's frames before it compares `npm run`.

The script banner this item began with is printed (`tests/integration/npm-loglevel.parity.test.ts`).
Same frames in `npx`: `esbuild-upstream-twin-tty-oracle-npx-spinner`.

## Next

Owner npm-client. Trigger: a user or a tool that misses the spinner, or the fork of the `npx` item
decided: one answer for both.
