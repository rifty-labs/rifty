---
area: shell
status: draft
title: "Local npx bypasses the script shell and reports a child signal directly"
created: 2026-12-28
why: "A terminal client sees a signalled command where npm returns a numeric failure status."
sources: [docs/public/compat/package-tooling.md, tests/browser-unit/local-npx.spec.ts, tests/browser-unit/fixtures/npx-oracle.ts]
code: [packages/shell/src/commands/npx.ts, packages/workbench/src/workers/npm-image.ts, packages/workbench/src/glue/npm-npx.ts]
---

## Context

Chromium, fallback npm image, 9a215f8f13. In the local `probe` of
`npx-oracle.ts`, run `process.kill(process.pid, 'SIGTERM')` at the end.
`npx probe` on Node 24.16.0 / npm 11.21.3 prints `Terminated`, exits 143.
The Workbench terminal reports `{code:null,signal:'SIGTERM'}`. Without COI
`project.run` reports 143. Distinguish cancellation of the whole command
(`local-npx.spec.ts`).

With `script-shell=/custom/sh` (missing) the same npm prints `npm error code
ENOENT`, `syscall spawn /custom/sh` and exits 254, for `npx probe` and
`npm run`. Local `npx` stops at `npm.exec.script-shell`; `npm run` runs the
script by sh without a word, as before.

Measured against the same npm at 6785da32db, local `npx` in both modes:

- `global=true` anywhere: npm exits 1, rifty runs the program.
- `workspace=true` or `=false` in a .npmrc is no name: npm exits 1
  (`filters.reduce is not a function`), rifty runs the program.
- Two members of one name: npm exits 1, rifty runs the program.
- A member whose package.json is not JSON: npm exits 1 in every member, rifty
  runs the program. With `packages/**` a package inside a member's
  `node_modules` counts as a member.
- A `user-agent` setting reaches npm's child. In a terminal npm sets
  `COLOR=1`. rifty does neither, nor under `npm run`.
- `production=true` or `only=prod`, `include=dev` and a `scope` without its `@`: npm
  works `omit` out twice and sets `NODE_ENV=production`; rifty does not, nor under
  `npm run`. Under `npm install` (`npm_config_audit` unset) the scripts miss it with
  `production=true` or `=0`, `include=dev` and such a `scope`, with `production=true`,
  `include=dev` and `location=user` too.
- `omit=true`, `include=true`, a section `[omit]`, `[include]`, `[only]` or `[also]` in
  an .npmrc, `only[]=` or `also[]=` beside a section `[only.0]`: npm exits 1, rifty
  runs the program.
- A member's own .npmrc: no `ignoring workspace config` warning. An invalid
  `registry` or `_auth`: exit 1 as npm, in rifty's words (`npx: …`).

With `script-shell=/bin/bash` in `bash/.npmrc`, the script's environment at
b91356dec0, both modes (npm: real bash; rifty: its own sh rules):

| In `bash/` | Variable | npm | rifty |
|---|---|---|---|
| `npx probe` | `SHLVL` | `0` | absent |
| `npx probe` | `_` | `<root>/node_modules/.bin/probe` | absent |
| `OLDPWD=/not-here npx probe` | `OLDPWD` | absent | `/not-here` |
| `OLDPWD= npx probe` | `OLDPWD` | absent | empty |

An `OLDPWD` that is a directory passes in both. With `/bin/sh` (dash) npm and
rifty agree: `OLDPWD` passes as given, no `SHLVL`, no `_`.

`npx -c "npx probe"`, `probe` in `node_modules/.bin`, measured from a linked
directory in both modes at b91356dec0 (COI also at 9a215f8f13, the base): npm
prints `npm error code EUSAGE` with the `npm exec` usage and exits 1; rifty runs
`probe` and exits 0. The outer npx exports `npm_config_call="npx probe"`; npm's
inner npx refuses a call beside a command (`npm_config_call='npx probe' npx
probe` alone exits 1 too). Local `npx` does not read that variable.

Separate observation for the image route in both modes. With the unmodified
probe, `npx -c probe` exports `npm_config_workspaces_update=""` from the
fallback image's `workspaces-update=false` setting. Clean npm 11.21.3 omits it.
The setting protects rifty's install (compat, npm commands beside rifty's install).

Without COI the rule "Ctrl-C ends npx itself" stands twice, in `commands/npx.ts` and in the `execBin` of
`no-coi-project-command.ts`: the second goes with the work on Stop's exit status there (task B13). Both take
the signal of `timeout -p 1 npx <bin>` for Ctrl-C: 130, npm 143.

No match for the signal case in backlog titles, code links, traps or declined concepts.
