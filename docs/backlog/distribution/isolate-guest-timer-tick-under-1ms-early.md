---
area: distribution
status: draft
title: A timer in the isolate guest can run about 1 ms before its delay has passed on the guest's clock
created: 2026-12-23
why: a guest that reads performance.now() around a timer can see less than the delay it asked for by whole-ms count, which Node's timer loop never allows
sources: [https://github.com/rifty-labs/rifty/pull/1048]
code: [packages/isolate-guest/src/bridge.ts, packages/runtime-js/src/builtins/timers.ts]
---

## Context

Found reviewing #1048. Measured 2026-12-23, Linux x64, Node 24.16.0, load average 93 to 105,
`setInterval(f, 10)` through `runCode`: at a tick, `Math.trunc(performance.now())` minus the
`_idleStart` of the tick before was under 10 in 1620 of 26860 ticks (6%). Most were short by
0.0 to 0.6 ms, the largest by 1.4 ms. #1048's rounding fix does not change it, and the loss does
not add up over an interval: its average stayed at 10.0 ms or more.

Cause: the bridge arms a host `setTimeout(tick, delay)` and runs the tick when the host calls it.
The host counts whole milliseconds of its own clock, whose boundaries are not the guest's
(`performance.now() - origin`), so its timer can fire up to about 1 ms early by the guest's.
Node compares its own clock with the timer's start and waits again when the delay has not passed
(`lib/internal/timers.js`, `listOnTimeout`).

Probe: a build whose bridge compares `performance.now()` with the due time when the host calls,
and arms the rest if it is early, had 0 early ticks of 26600. Its lowest 20-tick average was
10.48 ms, so waiting again makes the interval slower than Node's. Not checked: timer order
under that change, and browser hosts.

No matching item: `isolate-guest-timer-arm-gap` is about the order of two timers,
`runtime-js/timeout-host-order` about timers of one delay.

## Challenge

challenge: 2026-12-23 — finding capture, no premise critic.
