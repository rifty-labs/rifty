---
area: runtime-js
status: draft
title: "AsyncLocalStorage loses request context after await"
created: 2026-10-14
why: Real queue programs lose request identity after Promise suspension; documented sync-scope subset does not provide Node async-context behavior
sources: [tools/agent-bench/reports/summaries/2026-10-15-eval-v18-corrected/README.md, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/misc-stubs.ts, packages/io/src/util/async-resource.ts]
---

## Context

PR341 corrected-proxy queue-clear:4 exact final programs fail Rifty ALS check,
pass identical trusted judge on Node24.16.0 + genuine yocto-queue1.2.2 original
archive/SRI.2other queue programs also fail on Node (AbortError), mixed causes.
Raw6after-code/Node observers retained in corrected96 source archive diagnostics;
no rewrite/rescore. This gap lies beyond npm/proxy/oracle handoff repairs.

Minimal real parity (`runInNode`/`runInRifty`, MemoryVfs/module loader), script
and exact results in source gzip; run `pnpm exec tsx` on extracted observer
(adapt absolute worktree imports). `als.run({id:'request-1'}, async callback)`
prints before/after `await Promise.resolve()`:

```
Node24.16.0: sync request-1 / await request-1 / outside absent
Rifty:      sync request-1 / await absent    / outside absent
```

Birth: misc-stubs `run` finally restores previous store when callback returns
its Promise, before resumed callback reads store. Existing code comments and
compat modules mark synchronous-scope subset; full async propagation absent.
Standing builtin hook-stub draft explicitly excludes ALS; this capture records
its separate continuation boundary, not duplicate createHook work.

Dedup: runtime-js titles/code, goal maps, traps and ADR declined concepts had
no ALS continuation item; ADR-0580 §Declared rows notes a separate ALS ceiling.
Boundary: owned async continuation→builtin context, observable-order/torn-state;
no transport event loss/replay assertion, no proposed new coordination mechanism.

### Inquirer (2026-12-19)

pnpm 11.5.2 bundles `@inquirer/core` 11.2.1 (checkbox 5.2.1, confirm 6.1.1,
input 5.1.2; `pnpm approve-builds` = checkbox → confirm). Its hook engine needs
`AsyncLocalStorage` and `AsyncResource.bind`. Source:
`~/rifty-npm-pnpm-research/readline-prompts/survey/survey.md` §async_hooks
(local research folder, not in the repo). The probes are in
`~/rifty-npm-pnpm-research/readline-prompts/inq11/` (exact pnpm versions,
PassThrough input, keys space+Enter), run on live Node 24.16.0:

- real Node → `ANSWER ["a"]`;
- with ALS replaced by rifty's sync-scope ALS (`sync-als-preload.cjs`) →
  `REJECT HookError [Inquirer] Hook functions can only be called from within a prompt`;
- with, in addition, an `AsyncResource.bind` that snapshots every ALS store at
  bind time and restores it at the call (`sync-bind.cjs`) → still `HookError`.
  Trace: `getStore()` is undefined in `startCycle` after `setImmediate`
  (create-prompt.js:95) and in the rejection handler
  `.then(…, (error) => { effectScheduler.clearAll(); … })` (create-prompt.js:151).

rifty today:
- `packages/io/src/util/async-resource.ts`: static `AsyncResource.bind` is
  absent, so the call is a `TypeError`;
- same file: `runInAsyncScope` is a plain `fn.apply`, which does not restore
  the context the resource was constructed in;
- ALS (`misc-stubs.ts`): the store is lost across `setImmediate`, an explicit
  `promise.then` and `await` alike.

Chromium 148 (repo Playwright) has `typeof AsyncContext === 'undefined'`, also
with `--js-flags=--js-async-context`.

create-vite 9.4.1 (`npm create vite`) bundles `@clack/prompts` ^1.9.0
(a devDependency). A separately installed `@clack/prompts` 1.9.0 /
`@clack/core` 1.6.0 and their dependencies use none of `node:async_hooks`
(grep over `~/rifty-npm-pnpm-research/readline-prompts/clack/node_modules`,
2026-12-19). The prompts proven in rifty are clack's: browser
`npm-create-vite.spec.ts` and parity `readline/clack-prompts` (compat modules.md
`node:readline`).

2026-12-24, `@inquirer/prompts` 7.10.1, a spawned child whose stdin ended (COI, Chromium): `input(…)`
rejects with `HookError: [Inquirer] Hook functions can only be called from within a prompt`, Node
24.16.0 with `ExitPromptError` (3/3). `createPrompt`'s rejection handler calls `effectScheduler.clearAll()`,
which reads the store after the promise settled; every rejection of a prompt goes through it.

## Next

Owner runtime-js; trigger program uses ALS after await/timer/microtask, or claims
Node async-context compatibility. Preserve sync subset; investigate native
continuation authority and honest unsupported behavior at pickup. No shim/
Promise-patch approximation or implementation selected by this draft.

User decision 2026-12-19: AsyncLocalStorage is out of the npm/pnpm epic; there
is no PR for it now. This narrows the pickup investigation above to two
options:
- wait for native `AsyncContext`;
- a loader transform of async functions.

Start with a throwaway prototype that measures the transform's cost. No
implementation is selected until that prototype has measured it.
Weighed and rejected: carrying the store through rifty's schedulers plus a
patched `then`. It leaves the bare-`await` hole this item proves, its coverage
cannot be proven, and its misses are silent.
