---
area: runtime-js
status: draft
title: A `node <file>` entry outside "type": "module" reaches a preloaded require.extensions hook as in Node
created: 2026-12-20
why: Node's run_main hands such an entry to Module._load, so a `-r` hook (replaced `.js`, a registered suffix) compiles it; rifty runs ESM-detected entries past the hook, throws for `.foo`, and lexes a hook-run CommonJS entry as source
user_story: As a developer running `node -r @babel/register ./bin/cli` (or a register-style loader for a custom suffix), I want the hook to receive the entry as in Node, but today an ESM-syntax entry runs raw or fails with ERR_LEXER_ESM_SYNTAX / ERR_UNKNOWN_FILE_EXTENSION.
sources: [PR-971-review-r1-2026-12-20]
code: [packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/resolved-module-read.ts, packages/runtime-js/src/module-loader/cjs-interop-authority.ts]
---

## Context

PR #971 cross-review round 1 (Astra, Gemini, Opus), reproduced 2026-12-20 against Node v24.16.0
(`node -r ./pre.cjs <entry>`) and rifty `createModuleLoader` + `importNodeMain` over MemoryFsSync,
HEAD `e70aebe25` vs base `7e50610dc`. `pre.cjs`: `require.extensions['.js'] = (m) => console.log('hook', m.id)`
(or `['.foo']`). Node prints `hook .`, exit 0, in every row.

| entry (typeless scope unless noted) | base | HEAD |
|---|---|---|
| `cli.js`, `import p from "node:path"…` | ran as ESM, hook bypassed | same |
| `cli` (no ext), same source | hook ran, then `ERR_LEXER_ESM_SYNTAX` | ran as ESM, hook bypassed |
| `cli`, `"type": "commonjs"`, same source | hook ran, then `ERR_LEXER_ESM_SYNTAX` | same |
| `cli.js`, `"type": "commonjs"`, same source | hook ran, then `ERR_LEXER_ESM_SYNTAX` | same |
| `cli` + `.js` hook, `await 0; …` (lexer-transparent ESM) | hook ran | ran as ESM, hook bypassed |
| `cli.foo` + `.foo` hook (or `.js` hook), same source | hook ran | `ERR_UNKNOWN_FILE_EXTENSION` |

Two mechanisms: the main's format is decided without the hook table (`detectKind` route `main`,
`nodeMainImports`), and a CommonJS main goes through `loadAsyncResolved` → `importCjs`, which lexes
the file's source for a namespace after the hook ran (Node's CommonJS main is never lexed). The last
two rows are the only ones #971 made worse (it worked on base by accident: every unmapped file was CJS).

Node's rule (`run_main.js` `shouldUseESMLoader`, `cjs/loader.js` `findLongestRegisteredExtension`):
`.mjs`, `.wasm` or a `"type": "module"` scope → ES module loader, no hook — except `.cjs` (and
`.cts` under type stripping), which take the CommonJS loader in any scope (`node -r ./pre.cjs cli.cjs`
under `"type": "module"`: `hook .` in Node and rifty); otherwise the longest
registered suffix's hook, the default `.js` one detecting syntax and handing ESM on (`loadESMFromCJS`).

A preload that `require()`s the entry as an ES module (PR #971 review r3, Gemini; Node v24.16.0):
`node -r ./pre.cjs c/cli` (`c/` `"type": "commonjs"`, `c/cli` ESM syntax, `pre.cjs` requiring it) and
the same with `cli.foo`: Node runs the module once and exits 0 (its load cache answers the entry);
rifty runs it in the preload, then the entry fails `ERR_REQUIRE_CYCLE_MODULE` / `ERR_UNKNOWN_FILE_EXTENSION`
(`nodeMainImports` resolves without the loader's load-cache rule, `resolveModule`).

