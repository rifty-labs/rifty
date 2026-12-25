---
area: runtime-js
status: draft
title: "A method a subclass of `Console` overrides is never called: `class Logger extends Console { log(...a) { super.log('prefix', ...a) } }` prints without the prefix"
created: 2026-12-25
why: "priority over the other console rows: an ordinary logger class prints the wrong text, silently, on every host; its `log` never runs"
user_story: "As an author of a CLI, I want my logger that extends `Console` to print what its methods say, but today rifty calls the base methods"
sources: ["PR #1533 review round 2 (gpt-6.3-astra)", docs/backlog/runtime-js/builtin-alias-members.md]
code: [packages/runtime-js/src/builtins/console.ts]
---

## Context

Reproduced in-process 2026-12-25; before #1533 too:

```js
const { Console } = require('node:console');
class Logger extends Console {
  log(...a) { super.log('prefix', ...a); }
}
new Logger(process.stdout).log('x'); // Node v24.16.0: `prefix x`, rifty: `x`
```

rifty's methods are arrow functions the constructor puts on the instance, so they hide the subclass's prototype, and
`Console.prototype` has none for `super.log`. Node keeps them on `Console.prototype`; its constructor binds `this[key]` for
each of the prototype's keys (`lib/internal/console/constructor.js`), so it takes the subclass's.

By reading, not run: `group(label)` and `assert(false)` call `this.log` / `this.warn`, in Node the subclass's too.

## Question

None: Node's file fixes the shape. Decided (manager, 2026-12-25): a small PR of its own right after #1533.

## Parity cases

`super.log`; an overridden `log` called by `group`, `count`, `table`, `timeEnd`; an overridden `warn` called by `assert`; a method taken off
the instance (`const { log } = logger`); `Object.keys(new Console(…))`; `util.inspect(Console)`; `Console(process.stdout)` without `new`.

## Challenge

challenge: 2026-12-25 — finding capture; no premise critic (README §Challenge)
