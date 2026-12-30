---
area: runtime-js
status: draft
title: "A `vm.Script` lacks Node's own fields `sourceURL` and `sourceMapURL`"
created: 2026-12-28
why: "Node puts both on every script it compiles, `undefined` where the text names none; a tool that looks for a script's source map there finds nothing in rifty, in silence"
user_story: As a developer whose tool compiles files with `new vm.Script(text)`, I want `script.sourceMapURL` to name the map the text declares as in Node, but today it is `undefined`
sources: [docs/public/compat/modules.md, "review of PR #1908"]
code: [packages/runtime-js/src/builtins/vm/index.ts]
---

## Context

Node v24.16.0 (`ContextifyScript::New` sets both after the cache fields, writable, enumerable, configurable):

```js
const s = new vm.Script('1\n//# sourceURL=a.js\n//# sourceMappingURL=a.js.map');
[Object.keys(s), s.sourceURL, s.sourceMapURL]; // [['sourceURL', 'sourceMapURL'], 'a.js', 'a.js.map']
Object.keys(new vm.Script('1')); // ['sourceURL', 'sourceMapURL'], both undefined
```

rifty: no own fields, on either engine; no compat row. The rules for which comment V8 takes are already
applied to `sourceURL` for frames (parity `vm/run-in-this-context-own-source-url`).
