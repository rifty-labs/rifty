---
area: runtime-js
status: draft
title: process.platform/arch honesty (ADR-0026) vs real-code branching — recorded tension
created: 2026-06-11
why: ADR-0026 returns platform='rifty' and (since ADR-0601) arch='wasm32' (honest), but ubiquitous platform==='darwin'|'linux'|'win32' and arch branches then misfire; reconsidering a recorded ADR is the one fork that must go through a decision subagent, so this records the tension, not a change
user_story: As a developer running an npm package that branches on `process.platform`/`process.arch`, I want its `=== 'linux'`/`'x64'` paths to fire, but today `process.platform` returns `'rifty'` so the package hits its unknown-platform branch and misbehaves
sources: [docs/research/open-webcontainers-alternative-2026-06.md, ADR-0026]
code: [packages/runtime-js/src/builtins/process.ts]
---

## Context

ADR-0026 ratified honest values (`platform='rifty'`, `arch='wasm'`; amended by ADR-0601 on 2026-12-11 to `arch='wasm32'` while `platform='rifty'` stays active). The 2026-06 strategy research
flags this as a self-inflicted adoption wall: real npm code branches on `platform`/`arch` constantly
(postinstall scripts, binary selection, path handling), so honest-but-unexpected values misfire. The
counter-argument the research itself notes: code branching on `platform` usually does so to pick a
native binary that won't run in-browser anyway, so "fixing" the branch may just defer the failure.
This is a recorded-decision reconsideration — per the process rules it is NOT settled inline or by a
plain backlog edit; it requires a decision subagent that reads ADR-0026 + the new evidence and
produces a superseding ADR (if any). Blocked on that.

## Programs the name stops

What does not start, or loses the part it is installed for, by the name of the platform alone; add as met. Not here: a
package with no binary for `rifty`, which no name would give it. The user keeps `rifty` (2026-12-29).

| Program | Where | Its text |
|---|---|---|
| `playwright-core` 1.64.1; with it uptime-kuma 3.0.0-beta.4, whose server loads it | at load | `Error: Unsupported platform: rifty`; not with `PLAYWRIGHT_BROWSERS_PATH` set |
| `puppeteer` up to 25.7.0 | its `postinstall`, which ends `npm install` with 1; from 25.8.0 it says so and ends with 0 | `The current platform is not supported` |
| `puppeteer` 25.7.0, 25.8.0 | loads; `executablePath()` | `Cannot download a binary for the provided platform: rifty (wasm32)` |

## Options or Next

- Gate: evidence of real breakage attributable to the honest values (not hypothetical).
- Then: spin a decision subagent → superseding ADR deciding default `'linux'`/`'x64'` vs an opt-in
  shim vs status-quo.
- Hard boundary in any reversal: forbid per-package platform overrides (that boundary is the slope
  into the forbidden curation); expose rifty's true identity via a separate field.

## Reversibility

IRREVERSIBLE — contradicts a merged ADR (rule 3); resolution = decision subagent + superseding ADR.
Recorded here; blocked.
