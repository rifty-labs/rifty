---
area: net
status: draft
title: WebSocket permessage-deflate (RFC7692) — negotiate or honestly decline the client offer
created: 2026-06-18
why: full RFC7692 fidelity needs real deflate/inflate support; current bridge explicitly declines compression and compat says so instead of silently claiming support
sources: [PR#42 ws-honesty-audit ws-client-deflate-offer-dropped-silently, RFC7692, ADR-0573]
---
## Context
`client-upgrade.ts` leaves the client's `Sec-WebSocket-Extensions` offer out of the `open` frame, so the server's `req.headers` has none; every other header arrives. With both ends at default config this matches npm `ws` (`WebSocketServer` defaults `perMessageDeflate: false` → negotiates nothing). When guest code enables `perMessageDeflate: true`, real Node would negotiate RFC7692 and compress; rifty cannot honestly do that until an RFC7692 codec exists in `@riftydev/net`. The RSV1 guard remains a loud protocol close for stray compressed frames, and `docs/public/compat/http.md` says so (row `server.on('upgrade')`).

## Options / Next
Raw deflate/inflate are available (ADR-0573). Wire an RFC7692 codec into the bridge. Then forward the extension offer through the bridge, negotiate parameters, decompress RSV1 frames, compress outbound frames, and replace the compat note with parity coverage. Until then the bridge declines compression; do not forward the offer without the codec, because that would negotiate an extension the frame path cannot decode.

## Reversibility
REVERSIBLE — additive negotiation; the compat note + backlog record is the immediate honesty fix.
