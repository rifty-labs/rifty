---
area: runtime-js
status: draft
title: fs.rm/rmdir accept a bad `maxRetries`/`retryDelay` where Node throws ERR_INVALID_ARG_TYPE / ERR_OUT_OF_RANGE
created: 2026-12-26
why: a program passing a wrong retry option gets a remove instead of Node's argument error
sources: [PR t3/fs-rm-recursive-one-call, docs/backlog/runtime-js/reference/fs-rm-root-retry-options-node-probe.cjs, docs/backlog/runtime-js/reference/fs-rm-root-retry-options-rifty-probe.mjs]
code: [packages/runtime-js/src/builtins/fs-arguments.ts, packages/runtime-js/src/builtins/fs-entry-ops.ts]
---

## Context

Main `c61a3385e7`. `at.rm` (`fs-arguments.ts`) spreads the `retryDelay`/`maxRetries` defaults and checks
only `recursive`/`force`; `at.rmdir` checks nothing; `rmSync`'s `rmOptionsOf` checks `recursive`/`force`;
`rmdirSync` nothing.

Probes 2026-12-26 (files in `sources`), a missing operand, `force: true` for the rm forms, `recursive:
true` for the rmdir forms:

| options | Node v24.16.0: `rmSync`, `rmdirSync`, `rm`, `rmdir` (thrown at the call), `promises.rm`, `promises.rmdir` (rejected) | rifty main: `rmSync`, `rmdirSync`, `rm`, `rmdir`, `promises.rm`, `promises.rmdir` |
|---|---|---|
| `{ maxRetries: -1 }`, `{ retryDelay: -1 }`, `{ maxRetries: 1.5 }` | `ERR_OUT_OF_RANGE` in every form | ok, `ENOENT`, ok, `ENOENT`, ok, `ENOENT` |
| `{ maxRetries: 'x' }`, `{ retryDelay: 'x' }` | `ERR_INVALID_ARG_TYPE` in every form | ok, `ENOENT`, ok, `ENOENT`, ok, `ENOENT` |

Not probed: the message text, the order against the `recursive`/`force` checks, `rmdir` without
`recursive`. Retries themselves are not performed either. Open: which forms Node retries in and on which codes
(not probed here), and whether a rifty store answer would be retried to a different outcome.

Owner: manager npm epic (reported from the PR above).
