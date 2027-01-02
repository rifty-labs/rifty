---
area: net
status: draft
title: A page whose ear ends unseen hears no server of any port until an exchange ends with its server
created: 2027-01-02
why: ADR-0740 §4 says a request whose server lives waits on, and the next one to its port; measured, every new request of the page waits, to any port (S3)
user_story: As a developer with a preview open, I want a request to be answered or refused, but once the page's ear has ended none is, on any port
sources: ["C71 traces on main 38f0daacff, Node host: C71/trace-product.log, C71/trace-product-C.log, C71/scratch-trace-and-probes.diff in the fixes-3 evidence", ADR-0740]
code: [packages/net/src/cross-realm/page-ear.ts, packages/net/src/cross-realm/loopback.ts]
---

## Context

The page's channels go through its ear (ADR-0740). A dead ear is noticed only by its silence, inside `settled()`
(`page-ear.ts`, `answered` → `#lost`). A request calls that only through `gone()` (`loopback.ts`, `askSiblingRealm`):
when its server's realm or port is gone. While the server lives, nothing asks the ear.

Node host, the ear's thread terminated at 100 ms, the server alive (rows without a clock of their own; only the
30 s hang guard reds them):

| | the request |
|---|---|
| before the ear passed `accept` on | no answer, no refusal (30 s) |
| after it did (the server answers 200 ms later) | no answer, no refusal (30 s) |
| a new one, to a live server of another port | no answer, no refusal (30 s) |

Once the port is let go: `gone` → 5 s of silence → `#lost` → `ECONNRESET`. The user sees a preview whose
requests hang, every one of the page, until some server of it ends. No bound in rifty's code.

Reach: ADR-0740 §4 found no way in Chromium 148 that ends the Worker alone (a throw goes on, out of memory takes the
page, CDP does not close it). Only `terminate()` from the page, which rifty's code calls only in `#lost`.

Dedup: ADR-0740 §4 accepts a deaf ear for a request whose server lives and the next one to its port; new here is
the reach, every port of the page. `preview-messages-in-a-debugger-pause` is why the ear exists (lost frames), not
its end.
