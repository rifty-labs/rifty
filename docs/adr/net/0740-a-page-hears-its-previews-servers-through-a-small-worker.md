# ADR 0740: A page hears its previews' servers through a small Worker

Status: Accepted
Date: 2026-12

> TL;DR: while a debugger pauses a page, Chromium throws away the `BroadcastChannel` messages that come to it. A Worker of the page keeps the channels instead and passes each message on over its own port, which loses none.

## Context

A preview's requests and the `open` of its sockets go through the page that bridges the port (ADR-0688, ADR-0732), over
`BroadcastChannel`s. A breakpoint pauses it with the program's page: they are of one origin. Playwright pauses it at each
window a page opens. The messages of that time are gone: a `head`, a body's `end`, an `accept`. ADR-0676 keeps a request
from running twice for that; the answer is lost all the same, and a load could wait for ever.

It is the pause and not a slow machine: at 45 % and at 20 % of a CPU (`CPUQuota` of a systemd scope) a page in Chromium by itself lost no frame of 672
requests, the same page under Playwright lost some in each series.

## Decision

1. **One Worker a page**, for each copy of the module it loads (`page-ear.ts`), from its first bridge until the last one and the
   exchanges they began are over; a page that goes takes it along. Told to go it ends itself, behind the last frames: `terminate()` would drop them.
2. It opens, posts and closes for the page, in the page's order. Only the channels of the bridges: exchanges, ports, sockets.
   In a Worker nothing changes.
3. **The way is chosen before the first frame**, never in an exchange (but for a last `reset` once the Worker is gone). Where the Worker is refused (a policy), fails, or
   says nothing for 5 s, the page hears for itself as before, by ADR-0676's rules, and `console.warn` tells why, once.
4. A server's death is told by a lock, not by a channel: its last frames may still wait in the Worker. The page has them passed on
   (`settled`) before it ends the exchange. It waits 5 s for that at most: a Worker that does not answer is given up, and
   what the page opens from there on it hears itself. No event tells of a Worker's end, and nothing watches for it. What was
   open stays deaf: a request whose server lives waits on, so does the next one to its port, and the sockets of a bridge
   want a new bridge. In Chromium 148 no way was found to that: a Worker whose code throws goes on, one out of memory takes
   its page along, CDP does not close it. So no mechanism for it.
5. Its text is in the file that comes with the first bridge: nothing in a page's start set.

## Measured

Chromium 148, a loaded machine, 100 MB and small requests by the real preview in 36 rounds A-B-B-A; the rest in a page alone.

| | without | with | |
|---|---|---|---|
| Heard of 100 in a pause of 900 ms | 19 | 100 | Chromium 108 the same |
| 100 MB | | −3.9 % | 95 %: −8.2 … +0.4 % |
| A small request | | −0.04 ms | 95 %: −0.20 … +0.13 ms |
| Start | | 2 to 3 ms, seldom 10 to 25 | 0.2 to 0.7 ms of it hold the page |

`preview-fetched` under Playwright on one core shared with two busy loops (`taskset`), 20 runs each, half of them without COI:

| | without | with |
|---|---|---|
| Ticks of a Worker the page itself missed, a run | 2.5 to 4.8 % | 2.6 to 4.7 % |
| Requests that ended with a 502 | 8 | 0 |
| Runs that agree with Node in all | 12 | 20 |

20 runs of an earlier head had one red: an SVG page did not report. Node's own server loses it in the same browser too, now and
then.

## Rejected

- **A `MessagePort` from the server to the page**: only the server's ancestors can pass one on, and one in `spawnSync` does not
  answer (ADR-0671 rejected the kernel's table of ports for that). Without COI the owner is another, so two ways to keep.
- More repeats: a second answer is lost in the next pause, and a `POST` may not run again.
- Longer waits: a pause has no end.
- The host's `BroadcastChannel` replaced for all of rifty in the page: a Worker for as long as anything listens.

## Consequences

- The page of the program itself loses what comes to its own `WebSocket` in a pause: `backlog/net/preview-messages-in-a-debugger-pause.md`.

## Corrections

- 2026-12-31: §4 «It waits 5 s for that at most»: the 5 s are the Worker's silence, in which it says nothing at all; a single wait may be longer.
- 2026-12-31: §4 «What was open stays deaf: a request whose server lives waits on, so does the next one to its port»: the page ends with a `reset` every exchange still open when it gives the ear up, so its request fails (502, or a body that errors) and the next one is answered. Reason: a request without an outcome is a hang, and since each wait has its own echo one more order of events leads there. The sockets of a bridge still want a new bridge.
