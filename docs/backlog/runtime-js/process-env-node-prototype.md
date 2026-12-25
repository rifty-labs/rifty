---
area: runtime-js
status: draft
title: "process.env has not Node's prototype chain: an object with an anonymous own `constructor` over `Object.prototype`"
created: 2026-11-30
why: rifty's process.env is a plain object over `Object.prototype`; Node's has an object with an anonymous own `constructor` between them
sources: ["PR #482 review rounds 2–3"]
code: [packages/runtime-js/src/builtins/process.ts, packages/workbench/src/workers/no-coi-project-command.ts, packages/workbench/src/workers/dev-server-child-bootstrap.ts]
---

## Context

Node v24.16.0 (`node -e`, stable over 20 runs): `Object.getPrototypeOf(process.env)` is an object whose
only own key is `constructor` (function, name `''`, length 0; writable, non-enumerable, configurable;
`constructor.prototype` is that object), over `Object.prototype`; `console.log(process.env)` prints
`{ FOO: 'bar' }`; `process.env.hasOwnProperty('FOO')` true. rifty: a plain object, prints the same;
`Object.getPrototypeOf(process.env)` is `Object.prototype`, `inspect(process.env, { depth: -1 })` `[Object]` as Node.

Tried and withdrawn in PR #482: one shared `function () {}` prototype and `Object.assign` onto it. Three
traps found by its review round 3:
- a minifier names the function: esbuild 0.28.0 over the file — `constructor.name` `''` plain, `'a'` with
  `--minify`, `'NodeEnvConstructor'` with `--minify-syntax`; the production Workbench printed
  `rA { … }`. An explicit `name: ''` is needed, and a check on a minified build;
- `Object.assign(…, { __proto__: 'test' })` and `process.env.__proto__ = 'test'` lose the key with
  `Object.prototype` on the chain (Node makes an own key);
- `process.env.N = 1` stores a number (Node: the string `'1'`). The TTY colour depth adapts (`tty-colors.ts` `envReader`, decision 220 on PR #982): it reads the process's own env as Node's strings (`String(v)`, cut at a NUL), `undefined` as unset, any other env raw; it does not tell its own env from a plain object put in its place. Pin group (parity `tty/color-depth-terminal`, `color-depth-pipe`; Node / rifty main / head): a `{ ...process.env }` copy — string / no method / kept value raw; `FORCE_COLOR`/`NO_COLOR = undefined` with TERM — plain / colour / colour; `COLORTERM`/`TMUX = undefined` without TERM — colour / colour / plain; `process.env = { FORCE_COLOR: 1 }` — plain / colour (pipe: plain) / colour; a Proxy env with a throwing `getOwnPropertyDescriptor` — colour / colour / throws. Kill: when `process.env` coerces at assignment, `envReader` is deleted and every pin of this group must turn equal.
The default realm's env (isolate guest) has an object between, whose own `__proto__` data property keeps the key
(`process.ts` `emptyEnv`, ADR-0663; it had a null prototype, printed as `[Object: null prototype]`); the browser hosts' copies
(`{ ...spec.env }`) do not.

## Question

Node's chain alone, or an exotic env object (string coercion, `__proto__` as a plain key) with it? The
second needs a Proxy (`runtimeProxy`: inspect prints its target).

## Challenge

challenge: 2026-11-30 — finding capture; no premise critic (README §Challenge)
