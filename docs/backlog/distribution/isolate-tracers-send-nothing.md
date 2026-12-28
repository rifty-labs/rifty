---
area: distribution
status: draft
title: A tracer in the isolate has nowhere to send
created: 2026-12-27
why: dd-trace runs in the isolate and its traces are lost; the person who set it up hears of it only from the tracer's own log
sources: ["manager decision 2026-12-27: the ADR-0557 contract stays", docs/adr/distribution/0557-run-guest-code-in-a-disposable-child-process-holding-a-rifty-v8-isolate-isolated-vm.md]
code: [packages/isolate-host/tests/dd-trace.test.ts]
---

## Context

The guest has no network (ADR-0557): `http.request` to the agent throws `NotImplementedError`, a metric to
`localhost:8125` leaves as with no agent. The program itself runs as in Node.

## Next

Only if a host asks: its own egress is a host function (ADR-0591), or a named option that carries one agent's URL.
