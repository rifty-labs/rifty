---
area: runtime-js
status: draft
title: Equal-delay timers can fire out of Node order and expose different links
created: 2026-12-16
why: A cancellation queued inside a long interval can arrive one tick late.
sources: [docs/public/compat/process.md, PR-830]
code: [packages/runtime-js/src/builtins/timers.ts, packages/runtime-js/src/builtins/timers-host-lifetime.fault.test.ts, tools/node-parity-runner/cases/timers/timeout-programs.ts]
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

Unequal delays can swap too, when the expiries are about 1 ms apart
(2026-12-23, #1048): a `setInterval(f, 10)` callback that arms an 11 ms timeout
clearing the interval and then runs for 0.7 ms. Node ticks once more first in 297 of
297 runs; the isolate cleared it before that tick in 46 of 297, load average 103.
Each timer is its own host timer, rounded to whole ms when armed. Rounding the
re-arm delay up instead made it worse (135 of 301).

`timeout-state-clamped-order`: Node prints `one zero refresh omitted`.
Chromium can run the two initial zero-delay requests first, keeping order
within each host delay. `timeout-state-inspect-console`: Node shows the
first timer's `_idlePrev` as `[Timeout]`, rifty `[TimersList]`. Both links
show the delay while armed, without exposing neighbours.

Owner: runtime-js. Trigger: a guest relying on equal-delay ordering or traversing
timer links. No matching item in timer sources, epic maps, traps or declined ADRs.

## Challenge

challenge: 2026-12-16 — finding capture, no premise critic.
