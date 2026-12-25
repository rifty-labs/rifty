# ADR 0673: A no-COI child's Worker is created, served and ended by the owner

Status: Accepted
Date: 2026-12-24

> TL;DR: no-COI too has no guest realm that holds a Worker. The owner (the toolchain Worker)
> constructs every child's Worker from the init its parent built, and ends it, with all it
> started, on a sync call that returns before the parent hears of the end.

## Context

ADR-0666 §7 left no-COI children nested in their parent: Chromium drops a nested Worker's
termination notice when its parent's realm ends just after, and keeps the parent until reload
(ADR-0548). #1230: `nested.cjs` kept a Worker in about 1 of 40 runs, in CI too. A three-level tree
whose middle exits on its leaf's `'exit'` (leaf with ~1e6 objects): 14 kept per 100 trees on main,
none answering `evaluate`.

## Decision

1. The parent builds the whole init and asks by its host port (owner's realm: in place) with a token
   it made, its child's ports and a lane for the Worker's error. The owner constructs the Worker,
   posts the init on its `ready`, with the child's own host port. Its SW route is the one its parent
   opened for it: a caller of its own, started within its parent's (ADR-0650; federation routes
   by that caller's context), never the token it is ended by.
2. End: `no-coi-child.end` with the token, a sync XHR like any child request (in place in the owner's
   realm). The owner ends the Worker and those it started, ends its caller (and the callers within
   it), so a request still on its way is refused, and closes its host port, so a start it sent is
   not served. A start refused never had a Worker; its caller ends when the parent closes the route
   it opened for it (that call unanswered: with the parent's own caller, no throw). The parent
   calls the end before `io.complete()` and on a kill before its `'exit'`: after `'close'` nothing
   of it lands. The owner or the page blocked ≥ 30 s (the marking SW's 504; an older SW's unmarked
   one may be a proxy's, so it falls back as below): asked again until answered, where an `fs` call
   fails: no `'exit'` before the owner ended the child, and the child's write queued before is
   applied before `'close'` (`no-coi-blocked-owner.spec.ts`). What the user sees: a nested
   parent's `kill()` (or its child's `'exit'`) blocks that parent until the owner answers, and the
   killed child runs on meanwhile (timers, its own `fetch`): Node stops it at `kill()`. No upper
   limit while the owner is blocked (one SW timeout per attempt); the page gone answers 503, which
   ends the wait; the owner gone ends the parent too. A host-port end instead lets the child run
   on, and its write lands after `'close'` once the owner outlasts the parent's next call to it too
   (its settle: two SW timeouts; cross-review #1519). Owner unreachable (no Service Worker, a
   refused route) the end goes by the host port, never a throw into the parent's guest: the owner
   ends the child when it reads it, just after `'close'`, and no write of it reaches the owner
   without the SW. The owner ended: the parent, its Worker, ends with it. The parent ended during
   the call: no code of it runs again, and the owner ends what it started.
3. A token's end that comes before its start is kept; that start then starts nothing. A token taken,
   a caller that is gone, a frame of another shape start nothing; an unknown or repeated end ends
   nothing. Without its token no realm ends a child, and none sees another's.
4. stdio, IPC, signals and kill-tree stay direct ports between parent and child, as before.

Not one mechanism with ADR-0666's `hosted-worker.end`: that is keyed by the caller's context, and a
no-COI caller context is shared by a whole subtree (federation), so ids keyed by it would mix
siblings; and no-COI has no ring for the host's other duties (signals, stdin, a process table).

## Consequences

- Cost: a nested parent's start and child end wait for a free owner, as its `fs` does (ADR-0539);
  the end is one sync round trip: 1.6–2.3 ms (load ~60), nothing for the owner's own children; 50
  killed at once by a nested parent all closed after 704–924 ms, main 343–500 ms (about +8 ms each).
  Not batched: ends in one task could share a call only if `settle` held `'exit'`. A busy child is stopped by Chromium up to ~2 s later
  (`backlog/kernel/busy-thread-runs-after-terminate`), with its route already refused.
- Left: the page ends the owner right after the owner ended a child (dispose, retirement), the shape
  root children have always had; support probe Worker
  (`backlog/kernel/nested-worker-notice-drop-residuals`).
- Proof: `no-coi-child-processes.spec.ts` rows `…, no Worker from a guest realm` (a child realm's
  `Worker` throws: red on main), `killed-writer.cjs`, the leak assertion on every tree row;
  `no-coi-blocked-owner.spec.ts` (red without the retry); unit `no-coi-child-host.fault`.
- Kill condition: as ADR-0548.
