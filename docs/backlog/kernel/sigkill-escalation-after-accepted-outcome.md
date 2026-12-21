---
area: kernel
status: draft
title: SIGKILL escalation retains the accepted outcome
created: 2026-08-20
why: Escalation after SIGTERM still reports SIGTERM even when SIGKILL physically stops the Worker
sources: [PR #270 inline review 2026-08-20, ADR-0347, packages/kernel/tests/worker-terminal-drain.fault.test.ts]
code: [packages/kernel/src/process-manager.ts]
---

## Context

PR #270 stopped the Worker on first SIGKILL but never reached that branch after accepting
another end. Injecting a stranded active write reproduced an unkillable SIGTERM cut.

2026-12-12 (#763, ADR-0340 correction). Handle, local PID, remote and forwarded routes reach
the physical owner. It admits one stop even during the remote-descendant barrier. Settlement
or the existing deadline opens the cut and applies the stop without a retry. A self-exit or
global error cannot bypass the barrier. Peer close still can (ADR-0333). First SIGKILL stops
immediately where ADR-0548 permits. Both paths drain the committed prefix.
Guest `process.kill` and the emulated kill command do not expose this signal.

Node v24.16.0, child acknowledges SIGTERM then stays alive, parent sends SIGKILL, subscribed
pipes: close null/SIGKILL in 20/20. Open here: rifty retains the first accepted status
(SIGTERM). Changing the winning outcome needs an ADR-0347 decision.
