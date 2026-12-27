---
area: npm-client
status: draft
title: The refusal of a package version at `npm install` says neither which package asked for it nor what to do
created: 2026-12-27
why: the text speaks of rifty's own recipe ("admission rule semver-admits"); a developer who wrote only `vitest` in `package.json` cannot tell from it that Vite is the cause and that Vite 7 installs
user_story: As a developer running `npm install` without cross-origin isolation, I want the refusal to name the package that needs the version and what I can change, but today it names an indirect dependency and an internal rule
sources: [docs/public/compat/vitest.md, docs/public/compat/lightningcss.md]
code: [packages/npm-client/src/internal/shadow/admission.ts]
---

## Context

`devDependencies: {"vitest": "5.1.2"}`, Chromium without COI, 2026-12-27, all there is on the screen:

```
npm: Not implemented: lightningcss.version (no-COI lightningcss@^1.33.0 refused: substitutes lightningcss@1.32.0; admission rule semver-admits)
```

`lightningcss` is wanted by the newest Vite 8, which Vitest takes when no Vite is named; adding
`"vite": "^7"` makes the same project install and run. `esbuild.version` reads the same way
(`no-coi-esbuild-older-ranges`).
