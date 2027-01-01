---
area: net
status: draft
title: UDP between a project's own programs
created: 2026-12-27
why: a StatsD, syslog or DNS server written in JavaScript cannot run beside its client; mDNS (`multicast-dns`) starts nothing
sources: ["dd-trace and hot-shots at load, 2026-12-27", docs/adr/runtime-js/0640-files-a-program-s-first-use-reads-one-reader-one-place-one-override.md]
code: [packages/runtime-js/src/builtins/node-sockets/udp.ts]
---

## Context

`node:dgram` is Node's own code over a loopback with nobody on it: `bind` is refused by name, so a server cannot
start and lose its packets in silence (but for a form no application is known to write, `net/dgram-implicit-bind`).
One silent case is left: a program that sent from a socket and told
another program its port gets no answer from it, the datagram is lost (Node: it arrives). Within one program such
a send is refused.
Multicast groups are refused at the call.

## Next

Only for a real project that asks. The ports belong where TCP's are (`packages/net`'s registry), the datagrams on
a channel per port, as path sockets have (ADR-0660). Oracle: `hot-shots` with a `dgram` server, `dns2`,
`multicast-dns` on Node 24.16.0. Other machines stay out of reach.
