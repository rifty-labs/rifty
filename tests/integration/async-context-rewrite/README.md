# The async context rewrite against the source it was made from

Each program runs in fresh realms of one V8, as it is and rewritten (`rewriteScript`, ADR-0636), the
latter without and with an active store; what it prints must be the same, and no frame may be left
between jobs. The syntax tree of the rewritten text less the insertions must be the source's
(`tree.ts`, itself tested in
`async-context-rewrite-tree.test.ts`): text alone does not show a line the insertion joined to the one before it. Opt-in
(about a minute):

    RIFTY_ASYNC_CONTEXT_DIFFERENTIAL=1 pnpm exec vitest run --project integration tests/integration/async-context-rewrite.opt-in.test.ts

- `programs`: random functions of declarations, closures, `eval`, `try`, loops, `using`, generators
  (`programs.ts`; a seed gives the same ones). test262 has no function declared again in a block of an
  async body; these do. Each a second time with line ends for some `;`, and line ends and comments
  between any two tokens.
- `rejections` (`rejections.ts`): async functions of several stores throw, every `try` × `catch` ×
  `finally`, every way to wait for a pool's query and random ones, in Node and rewritten. An
  `unhandledRejection` listener reads Node's store; of one error thrown again and again, that or none,
  never another's.
- With `RIFTY_JS_TREES=<node_modules>:<node_modules>…` also `trees`, every distinct `.js`, `.cjs` and
  `.mjs` in them: not run, it must compile and have the source's tree, each function its own text and
  each call, `new` and `throw` its place.
- With `RIFTY_TEST262=<checkout of tc39/test262>` (last run: 3bdf15a) also `test262`, its files that hold
  `async` or `eval`, and `wrapped`, every synchronous one as the body of an async function after an
  `await`. `KNOWN` in `run.ts`: files that tell a getter read twice or early (compat `modules.md`).
  `CRASHES`: V8 13.6 dies on the source itself.
