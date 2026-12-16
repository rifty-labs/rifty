---
area: net
status: draft
title: A base HTTP upgrade can reach two servers and lose the explicit Host
created: 2026-12-16
why: A guest connecting to one WebSocket service can also open another listener, and virtual hosts receive the URL authority instead of the requested Host.
sources: [docs/adr/net/0151-http-websocket-upgrade-over-bridge.md, docs/public/compat/http.md]
code: [packages/net/src/http/server.ts, packages/net/src/ws/bridge.ts, packages/net/src/ws/channel.ts]
---

## Context

Owner net. Trigger when changing local WebSocket upgrades through the base HTTP agent.
On main `650a7269c`, `openWebSocketClientUpgrade` sends one open frame on each of
two channels. A registered HTTP server and an independent `BridgedWebSocketServer`
listening for the same path can both accept. `acceptUpgradeOpenFrame` reconstructs
Host from the URL. The Host difference also occurs with the independent listener absent.
These are separate from preview termination and frame decoding.

Reproduce from the checkout on Node v24.16.0 (PR #790, `cap-bridge.log` and
`cap-host-base-main.log`). Compare the listeners reached and the server's Host.
Node reports only `upgrade vhost.invalid`. Rifty reports both `bridge` and
`upgrade 127.0.0.1:6031`. Both clients receive 101.

```sh
node --import tsx --input-type=module <<'JS'
import node from 'node:http';
import { http, BridgedWebSocketServer } from './packages/net/src/index.ts';
for (const api of [node, http]) {
  const bridge = new BridgedWebSocketServer('ws://127.0.0.1:6031/chat');
  bridge.on('connection', () => console.log('bridge'));
  const server = api.createServer();
  let peer;
  server.on('upgrade', (req, s) => {
    console.log('upgrade', req.headers.host);
    peer = s;
    s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n');
  });
  await new Promise(r => server.listen(6031, '127.0.0.1', r));
  const req = api.get('http://127.0.0.1:6031/chat', { agent: false, headers: {
    Host: 'vhost.invalid', Connection: 'Upgrade', Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ=='
  }});
  const socket = await new Promise(r => req.on('upgrade', (res, s) => {
    console.log(res.statusCode);
    r(s);
  }));
  await new Promise(r => setTimeout(r, 50));
  socket.destroy();
  peer?.destroy();
  bridge.close();
  await new Promise(r => server.close(r));
}
JS
```
