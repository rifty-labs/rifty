---
area: net
status: draft
title: "`ws.close()` of an outside connection silently drops what the server still sends"
created: 2027-01-01
why: "a program on the npm `ws` client that sends its last request and calls `ws.close()` never gets the answer that is on its way, and nothing tells it; Node delivers it before `close`"
user_story: As a developer whose script asks an outside `ws` server and closes, I want the answer that Node gives me, but today it is missing and the script ends as if all went well
sources: ["#2251 review (C34), 2027-01-01: Chromium 148.0.7778.96 (COI Workbench) and the parity runner's Node host, against Node v24.16.0; main 5782de5bc8 alike"]
code: [packages/net/src/http/client-upgrade-file.ts, packages/net/src/http/upgrade-socket.ts]
---

## Context

The npm `ws` server on the same machine, the `ws` client 7.5.16 and 8.23.4 alike:

```js
const ws = new WebSocket(url);
ws.on('message', (data) => console.log('message ' + data));
ws.on('close', (code) => console.log('close ' + code));
ws.on('open', () => { ws.send('ask'); ws.close(); }); // the server: on 'message', send('re:' + data)
```

| program | Node | rifty, Chromium and the Node host |
|---|---|---|
| `send('ask')`, `close()`, an echo | `message re:ask`, `close 1005` | `close 1005` |
| `close()` in `'open'`, the server sent three messages at the connection | the three messages, `close 1005` | `close 1005` |

The Close frame the `ws` client writes becomes `close()` of the platform's `WebSocket` (`sendNative`), which drops every
message that arrives after it; a Close of Node goes one way, the server's messages are read until its own Close.
`WebSocketStream` of Chromium 148 drops them too. The same limit keeps `end()` from closing (`net/outside-upgrade-socket-hold`).

No test pins it. A program that waits for the answer before `close()` is as in Node.

## Next

The platform has no way to send a Close and read on. To hold the Close back until the server is silent would take a time
limit Node has not, and a server that waits for the Close would wait as long. To be decided by the owner.
