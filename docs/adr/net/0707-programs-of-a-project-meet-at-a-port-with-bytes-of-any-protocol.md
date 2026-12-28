# ADR 0707: Programs of a project meet at a port with bytes of any protocol

Status: Accepted
Date: 2026-12

> TL;DR: a `net.connect` to a `net.Server` of the project, in the process or in another, is a connection of raw bytes: the channel a path socket has (ADR-0660), reached through the port. Who listens decides: a `net.Server` lets the bytes in, an `http.Server` says that it answers requests, and the socket carries HTTP/1.1 as before (ADR-0689). Supersedes ADR-0689 item 5 inside the project.

## Context

`pg` with a server written in JavaScript, `ioredis`, `redis`, `mysql2`, `nodemailer` with `smtp-server` (these need `tls.createSecureContext` too), a chat: both ends
are programs of the project, and they could not meet. A socket read what the program wrote as HTTP/1.1 requests and refused
the rest; a server that speaks first was a refusal after 5 s. Path sockets already carried bytes between processes, in a
class of their own.

## Decision

1. **One `net.Socket`, one pipe.** `http/socket.ts` is both ends, at a port and at a path; `PathSocket` is gone. The bytes are
   `pipe.ts`: a channel per connection, a window, `end`, `gone`. It loads with the first connection, and imports nothing:
   its tools are handed in.
2. **The server chooses.** Its own method `[acceptBytes]` (`net.ts`) takes a connection's bytes; `http.Server` sets it to
   nothing and answers requests, over the wire of ADR-0689. At a path its bytes are read as HTTP (ADR-0705, Corrections); at a port they are not.
3. **The table of ports tells the client which one it is, and which `listen`** (ADR-0671: a cell holds the run, the count of
   takes, whether the server reads bytes). A client of an `http.Server` never opens a pipe. Another `listen` on the port, by
   the same process too, is another server: a connection to the one before is reset.
4. **The connection is the kernel's from `'connect'` on.** Between processes that is at once, whatever the server's thread
   does. The client's frames go behind its knock on the port's channel, with the whole window to fill, and wait in the
   server's process until that lets the connection in (`Inflow`). At its `accept` the client says `moved` there, last, and
   goes on over the connection's channel. It keeps a copy until then, for a server that listened but whose channel was
   not open yet: two copies of a window at most, one a process. A program that ends, or a socket that is destroyed, needs no way of its own: what
   it wrote is gone out. `server.close()` leaves the port's channel open for the connections let in.
5. **Where the client cannot know, it waits.** Without the table (no-COI), and at a path, `'connect'` comes with the
   server's answer: `accept`, `http`, `refuse`. In one process too: there Node's server hears of the connection first, and
   one that its listener resets was never made: the server's words go out as the listener returns.
   A knock carries no bytes then. A server that listens for a port another one had tells it `again` (ADR-0731), and it is
   sent anew, unless that one let the client in: it does so in the turn that finds the server open, so before the lock goes.
6. **Addresses.** `127.0.0.1` or `::1`. The client's port is taken from the table under a mark of its own: nobody can
   listen on it, nobody finds a server there.
7. **A connection goes out at one moment, to who listens then:** at the next tick to an address, to a name once it is
   looked up. The cell read at that moment goes with the knock, so a later `listen` neither hears it nor is taken for the
   one before; a server that is gone before it let the client in resets it, as Linux does with a closed backlog. A client
   destroyed after that moment is a connection its server has.
8. **Closes and sends have one order in a project:** the browser's monotonic clock, one for its realms to within its step
   (measured: 0.015 ms, 0.1 ms without isolation), strict in one realm. Bytes that went out before the peer's close,
   unread, are a reset; those after it are not, as in TCP. Neither end can tell alone. What had gone out by the reader's
   last read, and fits into 64 KiB with it, is read: one read of libuv's takes all that has come. A path's too.

Rejected: to keep what a client writes until the server answers, and hand it over as its program ends (a write's callback
waits for a busy server, each way to end needs its own rule, and each had a bug); guessing the protocol by the first bytes (a server that speaks first has none; SMTP's `EHLO` and a request line
look alike in a split write); a knock before every HTTP exchange of `http.request` and `fetch` (one more turn of the
channel for the requests that are nearly all there are).

## Consequences

- Outside the browser there is still no TCP: ADR-0689 stands there as it was, its refusals too.
- `http.request` and `fetch` to a bare `net.Server` still get one framed reply (`net/net-framed-reply-framing`).
- Without the table: a client of a busy server waits for it, clients of two processes may have one port number, and a busy process that was killed keeps its port for 2 s.
- TLS between two programs stays refused (`net/tls-between-own-programs`).
