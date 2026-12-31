---
area: npm-client
status: draft
title: "`npm install --no-json` and `--json=false` are refused"
created: 2026-12-31
why: they ask for the report rifty prints anyway; rifty exits 1 and installs nothing
user_story: As a developer whose `.npmrc` has `json=true`, I want `npm install --no-json` to install as in npm, but today it exits 1
sources: [docs/public/compat/package-tooling.md, "PR #2214 review"]
code: [packages/workbench/src/glue/npm-shell-command.ts, packages/workbench/src/glue/npm-config.ts]
---

## Context

npm 11.21.3 beside rifty at 6ff228ca5b (`npmBesideRifty`, tier `coi`), `package.json` with
`"dependencies":{"plain":"1.0.0"}`, for `ci` and `uninstall` with npm's lock:

| Command | npm | rifty |
|---|---|---|
| `npm install --no-json` | exit 0, installs | exit 1, nothing installed |
| `npm install --json=false` | exit 0, installs | the same |
| `npm install --no-json`, `json=true` in `.npmrc` | exit 0, installs, report as text | the same |
| `npm ci --no-json` | exit 0, installs | the same |
| `npm uninstall plain --no-json` | exit 0 | the same |

rifty prints `npm: flag '--no-json' not supported (M9 scope)`, for `--json=false` too: `npmWords` gives both as
`--no-json`, which `installFlagKind` does not know. `npm run` takes both.

`--json` is refused the same way, and that is another gap: rifty has no JSON report. `json=true` from a file or the
environment is not refused, and the report is text.

Dedup: `npm-install-no-save` and `omit-development-packages` are about other flags; no item, traps or §Declined
concepts row matches.
