---
area: net
status: draft
title: "What is written right before `destroy()` or `unref()` of an outside upgrade socket can be silently lost once more than about 2 MiB of it is unread by the server"
created: 2027-01-01
why: "a program that sends more than about 2 MiB, in one message or in many, to a server outside and at once `destroy()`s its upgrade socket (`ws.terminate()` in the callback of `send`) or `unref()`s it and ends: with a server that starts to read late (one message of 4 MiB: 100 ms) the rest does not arrive, no error; Node delivers all"
user_story: As a developer whose CLI sends a report over an outside `ws` connection and cuts it off once `send` called back, I want the report to arrive, but today a large one to a slow server vanishes without a word
sources: ["#2251 review (C34), 2027-01-01: Chromium 148.0.7778.96, COI Workbench, against Node v24.16.0 and main 5782de5bc8", "owner's decision in that review: declared, no time limit added"]
code: [packages/net/src/http/upgrade-socket.ts, packages/net/src/http/client-upgrade-file.ts, packages/runtime-js/src/builtins/host-async-keepalive.ts, tools/node-parity-runner/cases/http/websocket-outside-hold-programs.ts]
---

## Context

One message, then the cut; the npm `ws` server on the same machine reads nothing for a while after the handshake. Bytes
it got in rifty, the same for `socket.write(data, () => socket.destroy())`, `socket.write(data); socket.unref()` and the
end of the program, `ws.send(data, () => ws.terminate())` (`ws` 8); one run per cell:

| message | reads at once | reads after 100 ms, 1 s, 5 s |
|---|---|---|
| 64 KiB, 256 KiB, 1 MiB, 2 MiB | all | all |
| 4 MiB, 8 MiB | all | **none** |
| 16 MiB | **none** (`ws.send`: all) | **none** |

It is counted in all that the server has not read, not per message; about 2 MiB is where the loss begins, more may
arrive. A server that reads after 1 s, `destroy()` in the callback of the last write:

| written | the server got |
|---|---|
| 512 × 4 KiB | all |
| 2 × 2 MiB | 2097152 of 4194304 |
| 4 × 2 MiB | 2097152 of 8388608 |
| 8 × 2 MiB | 4194304 of 16777216 |
| 2048 × 4 KiB (`unref()` too) | 4358144 of 8388608 |

Node: all in every cell; its process waits for a write the kernel has not taken, `unref()`ed or not, and calls back
once it has. rifty before #2251: all too, as the process waited for the server to close the socket. A slower network than
this machine's own was not measured: the limit may be lower there.

Why: the process no longer waits for the server, the Worker ends and the browser drops what it has not sent. Only the
`close` event, after the server's answer to a Close, tells that all was read. The npm `ws` waits for it 30 s after
`ws.close()` (`closeTimeout`), then destroys the socket, `close` 1006: a server that first read 35 s after the
handshake got 1 MiB whole and nothing of 16 MiB, in Node too; at 5 s all, 1000 (`reference/outside-ws-close-30s/`).

The callback of a write runs at once, as soon as the message is given to the browser's `WebSocket` (`_write`), before C34
too; Node's comes once the kernel has the bytes. Put off until the browser has taken them it would not save 4 MiB. A
server that reads after 1.5 s: `bufferedAmount` is 0 after 22 to 31 ms, and the message was lost when the Worker ended
then (one run); `write()` of a `WebSocketStream` settles after 14 ms, lost in 3 of 3. (16 MiB: both after 1.5 s; whether
that saves it was not measured.) `WebSocket` has no event for `bufferedAmount`, so it would also take a poll by a timer.

Reproduction: the rows of 16 MiB in `websocket-outside-hold-programs.ts` (`lost`; parity
`http/websocket-outside-hold-faults`, browser-unit `outside-upgrade-socket-hold`): each reds once fixed. The rows of
64 KiB guard that a small last message arrives. The loss counted over several messages is not pinned by a test.

## Next

After `destroy()` with a message sent, hold the process until the browser's `close`, N seconds at most. Its price: a
time limit Node has not, and a `terminate()` of a dead connection ends the process N seconds late (C34, what #2251
fixed). `unref()` needs the same at the program's end.
