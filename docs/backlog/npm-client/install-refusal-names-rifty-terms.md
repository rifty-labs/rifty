---
area: npm-client
status: draft
title: The refusal of a package version at `npm install` says neither which package asked for it nor what to do
created: 2026-12-27
why: the text speaks of rifty's own machinery ("internals shim is proven for lightningcss-wasm@^1.23.0 only"); a developer whose dependency brings the package cannot tell from it which one, nor what to change
user_story: As a developer running `npm install` without cross-origin isolation, I want the refusal to name the package that needs the version and what I can change, but today it names an indirect dependency and an internal rule
sources: [docs/public/compat/vitest.md, docs/public/compat/lightningcss.md]
code: [packages/npm-client/src/internal/shadow/admission.ts]
---

## Context

The case it was found on is gone: since 2026-12-29 lightningcss installs at the version asked for (ADR-0543). What still
speaks so is a version below the proven range, `Not implemented: shadow-registry.lightningcss@1.22.1 (internals shim is
proven for lightningcss-wasm@^1.23.0 only …)`.

`devDependencies: {"vitest": "5.1.2"}`, Chromium without COI, 2026-12-27, all there is on the screen:

```
npm: Not implemented: lightningcss.version (no-COI lightningcss@^1.33.0 refused: substitutes lightningcss@1.32.0; admission rule semver-admits)
```

`lightningcss` is wanted by the newest Vite 8, which Vitest takes when no Vite is named; adding
`"vite": "^7"` makes the same project install and run.
