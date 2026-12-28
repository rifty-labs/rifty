---
area: runtime-js
status: draft
title: "A socket, request or signal of no domain is heard in none, whoever ends or sends it"
created: 2026-12-27
why: "a program inside a domain that closes a shared socket has that socket's `'close'` error answered by its own handler; in Node the process gets it"
sources: ["PR #1783, 2026-12-27"]
code: [packages/runtime-js/src/builtins/node-domain/domain-context.ts, packages/io/src/util/async-context.ts]
---

## Context

`w` is a domain, `s` a socket made outside it, `main` 3b8d00bf9f and PR #1783 the same:

```js
w.run(() => s.destroy());
s.on('close', () => { throw new Error('close'); });   // Node: uncaughtException; rifty: w's 'error'
```

So for a path socket, a port socket, an HTTP server's socket and request, `process.kill(process.pid, 'SIGUSR2')`. The run of a
frame without a domain (`run` in `domain-context.ts`), inside one that has a domain, does not leave it: what it
schedules is of `w`.

Tried in PR #1783 (branch `wip/domain-outside`: leave the domains entered for that run, enter them again after it) and taken
out in review. Its rows (`domain/ends-in-another`) hold; two programs that match Node today broke:

- the run throws and the program catches it: the domain has to be entered again, though not when nobody
  catches (an HTTP agent's `'free'` of a socket whose request has a bad timeout, inside a `try`);
- `d.enter()` without `exit()`, then `process.kill`: Node's listener runs in `d`, which is still on the stack
  when the signal comes, so the stack is not to be emptied for a later job.

It broke two more: `d.exit` replaced by a function that leaves nothing, then `s.destroy()` inside `d`, never ends; a
same-realm child whose output makes its parent's listener throw goes on without its own domain. And it held only for
a run inside another: after an `await`, in `.then`, in `queueMicrotask` and at the top level the error is still `w`'s;
without that condition `domain/random-programs` reds.

A simpler form (review of PR #1783): leave `run` as it is; `scheduleInFrame(frame, fn)` gives the frame as it is while
`fn` only schedules, `process.domain` unread. No stack to empty, none to restore. As a draft (six calls in `net`, the
signal's `raise`) it kept every `domain/` row and the programs above matched Node.

## Next

RED first: the rows of the branch and the two programs. Then tell the domain a job starts with from the one a run entered.
