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

## Tried in #2336: the source's words given back by the `toString()` mask

The gap stays as declared. Branch `t3/fix-f18-function-source-text`, last head `e1c737bfc1` (main `cf3d1134e3` merged in);
a slice of #1915. The loader's names are as long as the words and marked (`ªmport`, `ªunction`), and the mask of
`Function.prototype.toString` (`internal/async-context-text.ts`) gives `import` and `Function` back. No source is kept.

What it gives (Node v24.16.0, Chromium COI, 2027-01-02):

| | main | #2336 |
|---|---|---|
| make-synchronous 3 given a function that loads `delay` (its README) | `ReferenceError` | as Node |
| vite 8.0.16 with less 4.9.1, one `.less` file, `npm run build` (on `5363abe614`) | `ReferenceError: __import1 is not defined` | CSS written |
| 107 290 functions of 2544 files of `node_modules`, text against the source | | 415 mended, 0 worse |

Why closed: on main a direct `eval` of a function's text in the module that made the function works, because the text
holds the helper's name and a direct `eval` sees it in scope. With the word given back the text is the source's, and
what an `eval` or a `Function` inside it compiles no longer reaches the module's `import()`.

`f` a module function, `eval('(' + f + ')')()`. Generated set, 4690 cells (5 function forms × what is inside × `./d.mjs`,
`node:`, `data:` × 7 uses of the text × ES module and CommonJS): 420 mended, 870 where main = Node and #2336 is not:

| inside `f` | cells | #2336 |
|---|---|---|
| `eval("import('./d.mjs')")`, any literal spelling | 240 | load error |
| `new Function("return import('./d.mjs')")()`, `Function(…)`, `Function.call(…)` | 300 | `NotImplementedError` `module-loader.function-constructor-passed` |
| the call once more inside an `eval(…)`, so the text of `f` is its literal; a plain `import()` in `f` is enough | 180 | load error |
| the same with the `Function` forms | 150 | `NotImplementedError` |

The load error is silent, code 0 and no output, when the program waits on nothing else. `5363abe614`, before main was
merged in, gives the same answer in every cell: the change brings it, not the merge.

Silent rows of the change:
1. a text with `import()` run by `(0, eval)` or `vm.runInThisContext`: code 0, no output (main: `ReferenceError`);
2. a source's own `ªmport(` and `ªunction` read as `import(` and `Function` in a function's text;
3. the first and third rows of the table above.

Also: `toString()` of a function with `import()` or `Function` resets `RegExp.$1` and `RegExp.lastMatch` (on main an async
one's does).

Cost, Node host, per call: a text with `import()` 15–30 → 460–530 ns, an async one with it 440–670 → 710–770 ns; a text
without the mark 20–29 ns, as on main. Bundle +108 B gzip (611 781 → 611 889, limit 616 000).

To return: give the words back and keep what a direct `eval` of a function's text does on main, at every level of
nesting. Proof: the set below with no cell where main = Node and the change is not. One condition in
`function-construct-sites.ts` (rewrite a nested direct `eval`'s literal when the text itself came from an `eval`) was
thought of, not tried; by reading it reaches the `eval` rows only, not the `Function` ones, and #2260 took nested `eval`
out for its price (`eval-text-import.md`).

Set: `reference/function-source-text-levels/` (`levels.mts` writes the programs, `levels-cmp.py` compares, `levels.txt`
the result, `loud.case.ts` one cell alone, `run.probe.ts` the Chromium run; commands in its README). Node's 4690 answers
rerun on 2027-01-02: the same.

## Beside it on main

Found by #2336's review (main `1ae6bf0512`), Node v24.16.0; "silent": the program is not told. Rerun in the parity runner
on main `6221840470` (CommonJS): 2, 3, 5, 7, 8, 10.

1. `node -e`, `-p`, stdin and a `new Worker(text, { eval: true })` text: a function's text shows `$rimp0`
   (`node -p 'String(() => import("x"))'`: `() => $rimp0("x")`; `internal/node-process-globals.ts` `NODE_EVAL_IMPORT`).
   Silent; code built from such a text in another Worker throws `ReferenceError` (read, not run). Chromium COI.
2. V8 messages and `DataCloneError` quote rifty's names where Node quotes the source: `structuredClone(() =>
   import('node:path'))`, `v8.serialize(f)`, `port.postMessage(f)`, `class X extends f {}` (`__riftyDynamicImport(…)`),
   `Function('return 1')()()` (`$r000000(...)(...)`), the async-context insertions. Loud, only the text is wrong.
3. The program's own text that looks like an async-context insertion leaves `toString()`: `() => ({ ª: 1 }).ª` loses `).ª`;
   so do `ªc.r;` and `new(ª.e)(` in a string or comment. Silent. Of 4060 generated texts 140 wrong alike on main and
   #2336, 350 more wrong on both, differently.
4. The `toString()` mask is quadratic on a long run of `ª`: 20 000 characters about 3 s (a loaded machine: the growth, not
   the number). Silent.
5. `toString()` of an async function resets `RegExp.$1` and `RegExp.lastMatch`: `/(z)/.exec('z'); String(async () => {
   await 0 }); RegExp.$1` → Node `z`, main empty. Silent.
6. `Promise.reject(f)` unhandled: `rejection-reason-text.ts` takes `Function.prototype.toString` before the mask is set, the
   text has rifty's names. Loud. Read, not run.
7. `Object.getOwnPropertyNames(globalThis)` holds `ª` (and `ªª` when the module itself holds `ª`; main `6221840470`: both).
   Silent.
8. The second frame of an error `Function` throws (`new Function('a b')`, `Function(Symbol())`,
   `Function.prototype.toString.call({})`) is rifty's file (`function-import-routing.ts`, `host-async-hold.ts`), Node's
   the program's line. Loud, only the stack.
9. `CallSite#getFunction()` in strict code gives the function, Node `undefined`. Silent. Claimed by a reviewer, not checked.
10. An HTML comment between `import` and `(`: `() => import<!--c\n('./dep.mjs')` in CommonJS and in a direct `eval`'s
    text: the call works, `toString()` keeps the helper's name (`__riftyDynamicImport<!--c`), code built from the text
    throws `ReferenceError` (the call, the `eval` text and the error: a reviewer's run). Loud.
