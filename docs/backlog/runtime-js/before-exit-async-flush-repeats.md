---
area: runtime-js
status: draft
title: "An async `'beforeExit'` listener that arms a timer and clears it after 65 microtask hops is called again after each call"
created: 2027-01-02
why: "a CLI that flushes in `'beforeExit'` this way flushes again at each drain (four of four calls below), where Node calls the listener once and ends"
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/event-loop-keepalive.ts]
---

## Context

rifty's `NodeProcess`, timers and drain (`awaitDrain`) of `main` 3bf532dad0 run in Node, beside Node v24.16.0; 3 runs, the same each
time, 2027-01-02 ([b01.mts](reference/before-exit-async-flush-repeats/b01.mts)). The listener stops itself at its fourth call:

```js
let c = 0;
process.on('beforeExit', async () => {
  console.log('before', ++c); if (c >= 4) return;
  const t = setTimeout(() => console.log('expired'), 1000);
  for (let i = 0; i < 65; i++) await null;
  clearTimeout(t); console.log('done');
});
```

| | Node | main |
|---|---|---|
| 65 hops | `before 1`, `done` | `before 1`, `done`, `before 2`, `done`, `before 3`, `done`, `before 4` |
| 64 hops; `process.once`, 65 hops; no timer, 200 hops | `before 1`, `done` | as Node |
| `await new Promise((r) => setTimeout(r, 5))` for the hops | four times, as main | four times |
