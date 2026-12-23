---
area: runtime-js
status: draft
title: Timers run one host timer each, so close ones swap, an interval runs slightly fast, and links differ from Node's
created: 2026-12-16
why: A timeout that each tick of an interval re-arms can still run, a cancellation can arrive one tick late, and an interval can average less than its period.
sources: [docs/public/compat/process.md, PR-830, https://github.com/rifty-labs/rifty/pull/1048]
code: [packages/runtime-js/src/builtins/timers.ts, packages/runtime-js/src/builtins/timers-host-lifetime.fault.test.ts, tools/node-parity-runner/cases/timers/timeout-programs.ts, packages/isolate-host/tests/corpus.ts]
---

## Context

Node v24.16.0, `node -e` or the runtime's timers on a Node host:

```js
let n = 0;
const h = setInterval(() => {
  console.log(++n);
  if (n === 1) {
    const until = Date.now() + 35;
    while (Date.now() < until) {}
    setTimeout(() => console.log('head'), 20).unref();
  } else clearInterval(h);
}, 20);
```

Node prints `1 head 2`. Independent host turns print `1 2` and exit. With a
refed timeout clearing the interval instead, Node prints `1`, rifty `1 2`
(`timeout-state-same-delay`). A shorter callback can also cross a clock tick.
At 5bfcc7b28, delaying a due follower behind an unrefed head lost the last
host ref and the child's close event. Never lose the second tick.

`timeout-state-clamped-order`: Node prints `one zero refresh omitted`.
Chromium can run the two initial zero-delay requests first, keeping order
within each host delay. `timeout-state-inspect-console`: Node shows the
first timer's `_idlePrev` as `[Timeout]`, rifty `[TimersList]`. Both links
show the delay while armed, without exposing neighbours.

### Same root: a fast interval, and unequal delays that swap

Measured 2026-12-23 for #1048 on the isolate host, Linux x64, Node v24.16.0.
Programs: `reference/timeout-host-order/measure.mjs`.

**Fast interval.** The host counts whole ms of its own clock, whose boundaries are
not the guest clock's. `timers.ts` truncates the tick's start and the re-arm time by
the guest's clock, so a callback that crosses a guest millisecond asks for 9 ms of
10, and the host can run that tick up to about 1 ms before it is due. The next
period starts from the early tick, so the loss adds up. Lowest average of 20 ticks of
`setInterval(f, 10)`: 9.767 ms; Node's floor is about 9.95. Corpus row
`interval-never-early` was red for this in 1 of 5672 runs.

**Swapped timeout.** Each tick of a 10 ms interval clears and re-arms an 11 ms
timeout, for ten ticks (`measure.mjs repeat`). Node never ran it in 1160 runs; rifty
did in 2050 of 7199 (28%).

Fixes tried in `timers.ts`. Each stops the loss; each lets the timeout run more often.
Compare within a row only: rates move with load.

| Change | Timeout ran | Unchanged code beside it | Load |
|---|---|---|---|
| Subtract unrounded readings, round the host delay up | 491 of 1505 | 183 of 1504 | 160 |
| Count the next period from the due time | 585 of 1159 | 392 of 1160 | 91 to 94 |
| The same, host delay capped at one period | 2601 of 7196 | 2050 of 7199 | 88 to 114 |
| Count every timer armed in an early tick from its due time | 2301 of 6332 | 2078 of 6332 | 76 to 85 |

The first row is `measure.mjs single`: one 11 ms timeout, armed in one tick.

All four were rejected for that. The host's rounding decides which of two close
timers runs first, and an interval that runs fast wins more often, so repairing the
period alone gives up order.

### Direction

One queue ordered by due time, as the lists in Node's `lib/internal/timers.js`, with
one host timer for the world (manager, 2026-12-23). The trap is above: at 5bfcc7b28 a
due follower waiting behind an unrefed head lost the last host ref, and the process
ended early.

Done when, in one series with Node beside it:

- `measure.mjs period`: no `_idleStart` step under the period;
- `measure.mjs repeat` and `single`: 0 runs where the timeout beats the tick, as on Node. A
  longer chained probe saw Node itself do it in 15 of 1920 ticks at load 112, so a stray one
  is read against Node's count beside it;
- a process with a refed timer pending never ends early, an unrefed timer ahead of it included.

Then drop the note on the corpus row.

Owner: runtime-js. Trigger: a guest relying on equal-delay ordering or traversing
timer links. No matching item in timer sources, epic maps, traps or declined ADRs.

## Challenge

challenge: 2026-12-16 — finding capture, no premise critic.
