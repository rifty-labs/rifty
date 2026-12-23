# The async context rewrite against the source it was made from

Each program runs in fresh realms of one V8, as it is and rewritten (`rewriteScript`, ADR-0636), the
latter without and with an active store; what it prints must be the same, and no frame may be left
between jobs. Opt-in (about a minute):

    RIFTY_ASYNC_CONTEXT_DIFFERENTIAL=1 pnpm exec vitest run --project integration tests/integration/async-context-rewrite.opt-in.test.ts

- `programs`: random functions of declarations, closures, `eval`, `try`, loops, `using`, generators
  (`programs.ts`; a seed gives the same ones). test262 has no function declared again in a block of an
  async body; these do.
- With `RIFTY_TEST262=<checkout of tc39/test262>` (last run: 3bdf15a) also `test262`, its files that hold
  `async` or `eval`, and `wrapped`, every synchronous one as the body of an async function after an
  `await`. `KNOWN` in `run.ts`: files that tell a getter read twice or early (compat `modules.md`).
  `CRASHES`: V8 13.6 dies on the source itself.
