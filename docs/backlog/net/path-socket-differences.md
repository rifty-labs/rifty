---
area: net
status: draft
title: "Sockets of raw bytes, at a path and at a port: where they still differ from Node"
created: 2026-12-25
why: a program that copies a directory with a socket, ends a Worker that listens, or probes a name right after `process.exit()` sees another answer than in Node
sources: ["PR #1565 review, 2026-12-25", docs/adr/net/0660-a-path-socket-is-a-link-in-the-project-file-system-and-a-channel-per-connection.md]
code: [packages/net/src/path-socket.ts, packages/net/src/pipe.ts, packages/net/src/net.ts, packages/vfs/src/links.ts, packages/runtime-js/src/builtins/fs-cp/copy-paths.ts]
---

## Context

Node 24.16.0 and rifty, the same programs, 2026-12-25:

| program | Node | rifty |
|---|---|---|
| `createServer({ pauseOnConnect: true })`, `connect({ path, onread })` | work | `NotImplementedError` |
| `connect` to the entry of a server that called `process.exit()` | `ECONNREFUSED` at once | the same after 2.1 s: the parked thread's Web Lock goes when Chromium ends it (COI) |
| `connect` to a server whose thread is busy | connects at once (the backlog) | once the thread is free; a server that waits synchronously for that client waits for ever |
| `end(reply)`, then `destroy()` once the reply is out (`'finish'`, an immediate), the request unread | the reply, `ECONNRESET` | the reply, the end |
| `end()` in an immediate or a timer, one more waits behind it | that one, then `'finish'` | `'finish'` first |
| a listener of `req.on('data')` throws, `process.on('uncaughtException', () => {})`; on a path or over a stream | the request stays unfinished: `end` never comes | it goes on to `end`, and its handler may answer |
| `req.socket.bytesRead` of an `http.Server`'s paused connection, one chunk sent since | without it | with it: the chunk is in hand, unread |
| a write in `'connect'` to a server that has closed the connection, as one past its `maxConnections` | its callback gets `EPIPE`, then `'error'` `write EPIPE` | the callback hears no error; the same `'error'` |
| `pause()` in each `'data'`, then a reset | 131,072 of 190,000 bytes | all |
| `write` of 215,000 bytes to a peer that does not read | its callback; exits after `unref()` | waits for room and holds the process: the window is 212,992 |
| 180 writes of 1,024 bytes to such a peer | the last waits: Linux counts each packet's overhead | all are taken |
| `write` of 1 MB, then `process.exit()` | the peer gets 219,264 to 255,808 bytes | 212,992 |
| a `'data'` listener that throws, the program goes on | its ticks run after the next event | before it |
| `setTimeout` replaced (fake timers), then `socket.setTimeout(ms)` | `'timeout'` by the real clock | by the fake one; one without `refresh()` (Jest's legacy) is not restarted by a write |
| `resume()` while `timers.setImmediate` is replaced (fake timers) | the bytes that waited, the end | they wait for the real one, as every `'close'` of `net` does |
| `connect({ path, signal })`, the signal aborted before | `connect`, `ready`, then `error` `ABORT_ERR`, `close`; the server gets a connection | `error`, `close` |
| `end()` or `destroy()`, both ends in one process that is busy; an immediate, a due timer | the other end's `'end'` and `'finish'`, the immediate, its `'close'`, the timer | in Chromium the immediate and the timer, then all of the other end's: its frame is a message |
| both ends `destroy()`ed in one turn | the last one's `'close'` is first | the first one's |
| `destroy()`, then `setImmediate(f)` in that turn | `f`, `'close'` | `'close'`, `f` |
| `connect(path)`, then `process.exit()` or `destroy()` before `'connect'`, another process serves | the server lets it in: the end at once; after an immediate its bytes too | the server hears nothing; at a port too, from the next tick on |
| `connect()`, `end(bytes)`, then `destroy()` in an immediate | the bytes, the end | the end |
| at a port, the peer's reset, then in that turn this side's `write` that fits its window, or `end(bytes)` | the callback gets `ECONNRESET`, or `EPIPE` past the peer's end; `'error'` | the callback hears no error, `end` tells `'finish'`; then the same `'error'` |
| at a port, the peer's `write`, then its reset, then a write of a side that reads, in one turn | the peer's bytes are lost | they come, then the same `'error'` |
| `connect(at); server.close()` in one turn | `ECONNRESET` | `ECONNREFUSED` |
| `write` between the peer's end and this side's `'finish'` | its callback gets `EPIPE` | and `'error'` `EPIPE` |
| `fs.cpSync(dir, to, { recursive: true })` with a socket in `dir` | skips it | `ENXIO`, the rest is not copied |
| `fs.cp` of one | `ERR_FS_CP_SOCKET` | `ENXIO` |
| `fs.cp` of a file onto a path that holds a socket | replaces the socket | `ENXIO` |
| `fs.chmodSync` of one | the same `ino`, `mtime` | new ones: the mode is in the link's target |
| `worker.terminate()` of a thread that listens | the file goes | it stays, `ECONNREFUSED` |
| a natural end with an `unref()`ed server | the file goes | it stays |

At a port (ADR-0707), 2026-12-27, the rows above on errors, order and fake timers too:

| program | Node | rifty |
|---|---|---|
| bytes a sender gets rid of before its reader reads | about 4.2 MB on Linux's loopback | 2.7 MB |
| `remoteAddress` at a server that listens without a host | `::ffff:127.0.0.1`, `IPv6` | `127.0.0.1`, `IPv4` |
| no-COI: `listen` on the port a client connects from | `EADDRINUSE` | listens; two processes' clients may have one number |
| no-COI: `connect` to a server whose thread is busy | at once | once the thread is free, as at a path: a client's own time limit on `connect` (`ioredis` `connectTimeout`) may end it, and the server hears it come and go |
| a client that connects and exits in the milliseconds after another process's `listen()` returned | its bytes come | may be lost: that process's channel is not open yet |
| no-COI: `connect` to a server killed in a long computation | `ECONNREFUSED` | connects for 2 s more, then the end: its lock goes when Chromium ends the thread |
| two writes to a peer that has closed, unheard yet | the second one's callback gets `EPIPE`, then `'error'` | both callbacks succeed, then the same `'error'` |
| one write of megabytes to a peer that is gone | `false`, `write EPIPE` | `true`, its callback succeeds; the next write is `EPIPE` |
| `resetAndDestroy()` in a tick of the `'connection'` listener, one process | `connect ECONNRESET` | `connect`, then `read ECONNRESET`, as between processes |
| `end()` or `destroySoon()`, then `resetAndDestroy()` in one turn | `reset EINVAL` | `close` without an error |
| a busy server's second write to a client that left before it was let in | `EPIPE` | succeeds |
| no-COI: `http.get({ createConnection: () => net.connect(port) })` to a bare `net.Server` of another process that keeps the connection | the response | waits for the connection's end (`net/net-framed-reply-framing`); over a connected socket as in Node |
| `net.connect(port)`, then `server.close()` in a timer of 0 to 2 ms, one process | the client is let in and served | `connect ECONNRESET`: letting it in takes a few turns |
| a client that writes on after its server's process was killed | the end mostly, `read ECONNRESET` at times | `read ECONNRESET`: a death carries no time, so what went out after it counts as unread |
| `connect` to `::1` where a server listens on `127.0.0.1`, or the other way round | `ECONNREFUSED` | connects: a port has one server, whatever its address |
| a `lookup` that gives several addresses where nobody listens | `AggregateError` `ECONNREFUSED` of all | `connect ECONNREFUSED` of the first IPv4 one |
| a `lookup` that gives an IPv4 address as family 6 | `connect EINVAL` | connects |
| `'lookup'` of a socket without a `lookup` of its own; `'connectionAttempt'` of any | come | do not |
| a second `connect()` on one `net.Socket` | connects anew | `NotImplementedError` `net.Socket.connect` |

## Next

`pauseOnConnect` (one class has both ends now), then a second `connect()`: a client that keeps its socket reconnects so.
