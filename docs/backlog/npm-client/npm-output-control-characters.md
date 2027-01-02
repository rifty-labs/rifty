---
area: npm-client
status: draft
title: The banner of a script prints the control characters of its command as they are, where npm shows them as `^G`, `^[`
created: 2027-01-02
why: a command with BEL, ESC or a C1 character reaches the terminal as those bytes; npm 11.21.3 writes each in a visible form
sources: [docs/backlog/npm-client/reference/npm-output-control-characters/probe.mts, docs/backlog/npm-client/reference/npm-output-control-characters/main.txt]
code: [packages/workbench/src/glue/npm-log.ts, packages/workbench/src/glue/npm-scripts.ts]
---

## Context

Review of #2214 (D08), its "Not covered". Since #2214 rifty's npm lines go through npm's `redactLog` alone
(`npm-log.ts`).

`pnpm exec tsx docs/backlog/npm-client/reference/npm-output-control-characters/probe.mts`, `main` a2e57ba5bf,
2027-01-02, Node v24.16.0, npm 11.21.3; rifty's `npm` shell command in Node (`npm-beside-rifty.ts`, COI and no-COI tiers
the same, not a browser). `main.txt`. A script `echo a<U+0007>b<U+001B>c<U+009B>d > /dev/null`; its banner on stdout,
between `a` and `d`:

| Banner | npm | rifty |
|---|---|---|
| `npm run x` | `a^Gb^[c^[d` | `a`, U+0007, `b`, U+001B, `c`, U+009B, `d` |
| the project's `postinstall` at `npm install` | `a^Gb^[c^[d` | the same bytes as above |

Not run in a browser: what the Workbench terminal does with these bytes was not measured.

Dedup: `npm-messages-show-address-password.md` is of passwords in rifty's texts; no item or trap names control characters
of npm's output.

## Next

Owner npm-client. Trigger: a script command with a control character.
