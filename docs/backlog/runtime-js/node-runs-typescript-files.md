---
area: runtime-js
status: draft
title: "Node runs a TypeScript file: `node app.ts`, `import` and `require` of `.ts` strip its types"
created: 2026-12-23
why: "Node 24 runs `.ts` files by default. In the Workbench terminal none runs, so `node app.ts` fails, and so does a config that imports a neighbour `./cfg.ts` (Next.js 16 with its wasm swc)."
user_story: "As a developer, I want `node app.ts` to run as on my machine, but today it exits 1."
sources: [docs/adr/runtime-js/0052-ts-on-import-transform-hook.md, docs/public/compat/modules.md]
code: [packages/runtime-js/src/module-loader/cjs.ts, packages/runtime-js/src/module-loader/esm-job-preparation.ts, packages/runtime-js/src/module-loader/loader.ts]
---

## Context

Probe 2026-12-23, Chromium COI Workbench terminal beside Node 24.16.0. Files; `package.json` has no `"type"`,
`m/package.json` says `"module"`:

```
cfg.ts, m/cfg.ts   export const flag: boolean = true;
plain.ts           const n: number = 1; console.log('plain', n);
entry.ts           import { flag } from './cfg.ts'; const n: number = 1; console.log('entry', flag, n);
req.cjs            console.log('req', require('./cfg.ts').flag);
imp.mjs            import { flag } from './cfg.ts'; console.log('imp', flag);
m/main.ts          import { flag } from './cfg.ts'; const n: number = 1; console.log('m', flag, n);
m/main.js          import { flag } from './cfg.ts'; console.log('mjs', flag);
```

| Command | Node, exit 0 | rifty, exit 1 |
|---|---|---|
| `node plain.ts` | `plain 1` | `NotImplementedError` `module-loader.ts-via-require` |
| `node entry.ts` | `entry true 1` | the same |
| `node req.cjs` | `req true` | the same |
| `node imp.mjs` | `imp true` | `SyntaxError`: `cfg.ts` "does not provide an export named 'flag'" |
| `node m/main.ts` | `m true 1` | `ModuleLoadError`: TS transform not configured |
| `node m/main.js` | `mjs true` | the same |

Node's `entry.ts` and `imp.mjs` also print the `MODULE_TYPELESS_PACKAGE_JSON` warning on stderr.

- `transformSource` (ADR-0052) is async and no product host passes one, so ES modules have no transform either.
- `require('./cfg.ts')` needs a synchronous one. Node's is amaro (swc as wasm), types erased in place.
- Next.js 16.5.3: wasm swc leaves `import` in `next.config.ts` as is, on Node too; Node then loads
  `./cfg.ts` itself. The failure is this item's, not swc's.
