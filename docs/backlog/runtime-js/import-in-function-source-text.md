---
area: runtime-js
status: draft
title: "`fn.toString()` shows rifty's name for `import()`, so code built from that text throws"
created: 2026-12-27
why: "Vite runs its Less compiler in a Worker made from a function's source text; the text holds rifty's helper name instead of `import`, and a Vite project with a `.less` file neither builds nor serves it"
user_story: As a developer with a Vite project styled in Less, I want `npm run build` to compile the styles as in Node, but today it fails with `__import1 is not defined`
sources: [docs/public/compat/modules.md, ADR-0636, docs/backlog/runtime-js/function-constructor-passed-import-base.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench"]
code: [packages/runtime-js/src/module-loader/esm-ast.ts, packages/runtime-js/src/module-loader/cjs-source-rewrite.ts, packages/runtime-js/src/module-loader/function-import-routing.ts]
---

## Context

Parity runner (`runCase`, 2026-12-27, `d8d5b785fd`), Node v24.16.0; for CommonJS the same lines in an async function:

```js
const f = async () => (await import('node:path')).sep;
console.log(f.toString());
console.log(await new Function('return ' + f.toString())()());
```

| | text | call |
|---|---|---|
| Node, ES module and CommonJS | `async () => (await import('node:path')).sep` | `/` |
| rifty, ES module | `async () => (await __import('node:path')).sep` | `ReferenceError: __import is not defined` |
| rifty, CommonJS | `async () => (await __riftyDynamicImport('node:path')).sep` | `ReferenceError: __riftyDynamicImport is not defined` |

An async function's constructor gives the same error. The text is wrong in silence; only a program that
compiles it again throws. The loader renames `import` in the module's source, and the name exists only in
that module. `Function.prototype.toString` already takes out the insertions of ADR-0636 §7, not this one.

Program: vite 8.4.5 with less 4.9.1, one `src/style.less`. Node: `npm run build` exit 0, `npm run dev`
serves the CSS. rifty: build exit 1, and the dev server ends at the first request for the file:

```
ReferenceError: __import1 is not defined
    at new FakeWorker (…/vite/dist/node/chunks/node.js:6490:47)
    at makeLessWorker (…/vite/dist/node/chunks/node.js:33141:9)
```

Dedup: `function-constructor-passed-import-base` is about which module `import()` resolves from, once the text
says `import`; `esm-import-binding-message-names` is the same leak in messages. No match in traps or §Declined
concepts.
