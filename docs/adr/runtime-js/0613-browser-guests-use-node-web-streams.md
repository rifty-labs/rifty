# ADR 0613: Browser guests use Node web streams

Status: Accepted
Date: 2026-12

## Context

pnpm's bundled undici waits on every response with `stream.finished`. Node observes a
closed promise even on a locked stream. An observer on Chromium's public readers missed
12 of 24 lifecycle cases, including tee, pipes and close without a reader.

## Decision

Generate Node v24.16.0's web streams beside the ADR-0575 core. Keep the source set
separate so the isolate can retain its ceiling. Bind the realm's stream predicates,
adapters, abort listeners and current zlib. Only writable writer promises query V8's
pending bit. Track their resolver calls. Chromium 108 uses a zero-length view to test
detachment and structured clone to move the buffer.

Install once before the ADR-0541 Fetch classes. The network and Blob adapters already
pull from native readers. Their outer byte streams now use Node's constructors.
Remove the reader proxies, Response witnesses and releaseLock probes.

Before installation, IO captures the host Blob reader, Response and compression
constructors. Snapshots, npm images, tarballs and preview decoding use those
bindings. A reused Worker can apply a snapshot after `runBin` exits, when
guest zlib callbacks no longer run.

Blink's BodyInit stringifies a Node stream. At saved Fetch and native Response
construction, IO wraps a Node readable in a native stream with zero high water
mark. One native pull reads one chunk. Cancellation reaches the original reader.
Git uses this path via node:http. Loopback and preview rebuild Request and
Response with their own realm's streams. Preview sends chunks between Workers.

For structured clone and guest MessageChannels use Node's transfer hooks.
Chromium moves the private ports and
clones both message and stream references in one graph. Restore the instances in
place to preserve aliases and cycles. Invoke the transfer hook after serialization
of the message so a failed clone leaves the sender unlocked.

## Consequences

Same-realm children share the realm's stream classes. Each child binds the two
compression constructors to its own zlib so pending work holds that child open.
The receiving process owns pending transfers through its submitted I/O set.
Worker thread transfers keep the named refusal. Native serialization still sees
enumerable expandos. Clone admission has the same accessor ceiling as Fetch objects.
The browser scheduler still differs from Node for ticks inside promise reactions.
Proof in `browser-stream-objects/web.cjs`, the per-host operation tables and
`worker-transfer-list-stream`.
