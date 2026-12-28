# ADR 0271: Correlated service-worker control proofs fence Workbench preview revocation

Status: Accepted
Date: 2026-07

> TL;DR: each service-worker control proof owns a reply `MessagePort`; Workbench
> closes a mounted preview only after a correlated post-GOODBYE proof settles.

> Correction 2026-12-27 (ADR-0123 note): no Worker owns a preview port, so the limits below about a
> Worker owner hold only for a host's own `hooks.binding`.

## Context

`setupPreviewBridge` teardown posts `rifty:preview:goodbye`, then removes its
page listener. `postMessage` only enqueues the frame. A fetch immediately after
`Project.close()` could therefore reach the SW first: the SW still saw the
window as ready, sent a request to the removed listener, and waited forever.
PR #148 browser CI caught that exact third A→B→A revocation race.

The existing control proof could not fence it. PING/PONG used the shared
service-worker message stream with no correlation. A delayed readiness PONG
could satisfy a later close barrier before the SW processed GOODBYE.

## Decision

- Every control-proof attempt creates one `MessageChannel`, transfers its reply
  port with PING, and accepts PONG only on the retained port with the exact frame
  and routing versions. Controller replacement closes the old channel and
  starts a new attempt; settle, abort, and timeout close all owned ports.
- The SW replies on the transferred port when present. Zero-port PING keeps the
  source-reply behavior for existing callers. This is an additive transport
  option, so `SW_FRAME_VERSION` stays unchanged. A fresh host controlled by an
  old SW ignores its uncorrelated global PONG and waits for `controllerchange`;
  if the replacement never claims, the existing bound rejects loudly.
- Same-source messages to one controller are FIFO. Workbench route teardown
  enqueues GOODBYE, then starts the correlated proof. Its PONG therefore proves
  the controller processed the earlier revocation. If the controller changed,
  the replacement owns no stale registration and the proof targets it instead.
- Preview readiness records a successfully mounted route independently of
  teardown success. Its close tears down the route, then conditionally waits for
  the barrier. Public run close, project close, and physical run retirement all
  compose that same close. Teardown or proof failure stays loud and aggregated;
  repeated close returns one promise.
- Rejected: delay/microtask heuristics; a fetch probe that can itself enter the
  stale route; an explicit GOODBYE ACK/generation (third coordination
  mechanism); a generic SW reply timeout, which could mask a real Vite response
  and remains owned by `service-worker/preview-dispatch-termination-chokepoint`.

## Consequences

- Fulfilled project close means a later preview fetch cannot be dispatched to
  its removed page listener through stale SW readiness.
- Open/readiness proofs also stop accepting stale PONGs from prior attempts.
- A project with no mounted route pays no barrier. A routed project pays one
  bounded control round-trip; controller/protocol loss rejects close visibly.
- Already-dispatched requests and arbitrary lost replies remain outside this
  barrier and inside the existing generic termination-chokepoint backlog.

## Correction — 2026-12-17 (#907)

The barrier does not cover every fetch, also after close settles.

- Project close aborts the proof of a withdrawal it overtakes, sees no mounted route and settles
  with GOODBYE unproven.
- A request the SW sent before it read GOODBYE, or for a page that came up with another port, met
  no listener for its port and waited forever.

So the page answers: from its first bridge on, 503 `No client to serve preview port <port>` for
every request no bridge took. It decides after the event reached every listener, and taken requests
are shared by all copies of this or a later version on the page: a closed bridge of one copy never
answers for the live one of another, and a bridge that closes itself while serving still answers.
Limit: an older copy whose routing version matches the Service Worker's (0.7.0 to 0.12.0 with a
current `sw.js`) and a page's own listener on the exported protocol do not mark what they take, so
they get 503 unless they reply in the task that delivered the request; a later reply races the
page's zero-delay timer. Requests the SW sends straight to a Worker owner are not covered. Accepted:
on the page, previews only through `setupPreviewBridge` of one `@riftydev/*` version. The barrier
stays as it was; a longer one cannot settle a request already sent, and made close of a project
whose proof had failed wait again and reject.

Still in `preview-dispatch-termination-chokepoint`: the page or Worker owner dies after the request
was sent, and a reply frame that is lost or unreadable.
