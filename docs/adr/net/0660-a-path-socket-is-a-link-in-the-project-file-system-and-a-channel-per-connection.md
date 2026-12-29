# ADR 0660: A path socket is a link in the project file system and a channel per connection

Status: Accepted
Date: 2026-12

> TL;DR: `net.Server.listen('/path')` creates a link to `/proc/rifty-socket/<mode>/<id>`; the bytes go over a BroadcastChannel per connection, against room the receiver grants.

## Context

tsx waits for its parent's pipe before it runs the script; tools talk to their daemons the same way. Ports carry
HTTP requests here, not bytes. A name must be exclusive across processes, scoped to a project, visible to `fs`,
and stay behind when its process is killed: `listen` is then `EADDRINUSE`, `connect` `ECONNREFUSED`.

## Decision

1. **Name = file system entry.** The project's one store already gives exclusive create (`symlink` is `EEXIST`),
   the project's scope, `rename`, `unlink`, persistence and the stale file. The entry is a link node whose target
   no walk follows; the namespace view (`links.ts`) shows it as a socket: `isSocket()`, mode, `ENXIO` on open.
   No lock, registry or project key of its own.
2. **`<id>` = `<realm>.<n>`.** A client knocks on the realm's channel. A realm that is gone gave up its lock
   (`realm-life.ts`): `ECONNREFUSED`. A living one that closed the server refuses.
   Every realm with `net` asks for its lock as it boots, and its program starts once it is held (`realmHeld`).
   Not `listen` alone: the entry is seen at once, but Chromium sends a worker's first lock request only when its
   thread is free, so a server busy after `listen` looked dead (20 of 20; 3 of 272 where the thread was free).
3. **Room in bytes.** 212 992 unread bytes per direction, Linux's default socket buffer; the receiver gives room
   back as its stream takes bytes, a full sender resumes at three quarters. Measured against Node: the same number of
   16 KiB `write()`s before `false`, no `'drain'` while nobody reads. Linux charges each write its bookkeeping too:
   1 KiB ones stop after 157 there, 272 here.
4. **Close.** `end` is a FIN, `gone` a closed descriptor. Closed or killed with bytes unread: `ECONNRESET`,
   once what it sent is read; otherwise the end, and `EPIPE` on the next write.
5. **Process.** libuv's model: a connect or a write that waits for room holds it past `unref()`; a socket does only
   while it reads, and a reader that stopped hears of an end or a reset when it reads again. Its end closes its sockets
   by frame (`endSockets`): a thread parked by `process.exit()` keeps its lock about 2 s more.

## Sweep (§Class-kill)

| Mechanism | Why not this one |
|---|---|
| `port-claim.ts` | a port has no entry anywhere; a path has, and a second authority beside the store would disagree with `rename`/`unlink` |
| `realm-life.ts` | used as is |
| upgrade bridge (`ws/bridge.ts`, `upgrade-socket.ts`) | carries WebSocket messages, no flow control (`backlog/net/ws-bridge-flow-control`) |
| preview port (`preview-port.ts`, `answer-until-drained.ts`) | one request and one reply, the Service Worker on the other end |

A framed duplex with byte room is the only one of its kind here. A connection at a port takes it too (ADR-0707,
`pipe.ts`); the next user (ws bridge) takes this one, not a copy.

## Rejected

- A Web Lock per path: needs a project key no process has, and cannot leave a stale file.
- A socket node kind in every store (memory, OPFS index, mirror, layers): four formats for one bit.

## Consequences

- What reads the store below the view sees a dangling link: `Dirent` of a socket says `isSymbolicLink()`,
  an archive carries it as a link. A restored one is a stale socket.
- `http.Server` on a path and `socketPath` carry HTTP/1.1 over these bytes (ADR-0705, Corrections).
- The server's thread answers a `connect`, not a kernel's backlog: while it runs synchronous code the client waits.
- A frozen tab keeps its connections, as a stopped process does.
- Without COI one realm runs a command's programs in turn: each one's end closes its sockets (`endSockets`), or the
  next would answer for it.
- A program's own link to `/proc/rifty-socket/…` is a stale socket too; Linux has nothing there to link to.
