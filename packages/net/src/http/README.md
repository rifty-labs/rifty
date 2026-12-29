# `node:http` over the port registry

Belongs:
- the client: `client*.ts`, `held-writes.ts`, its agent (`agent*.ts`, `proxy-config.ts`), what it connects with and refuses (`connect-options.ts`), a request over a socket the program gave (`own-socket.ts`);
- the server and what it hands to a listener: `server*.ts`, `request.ts`, `reply.ts`, what Node's parser refuses of either (`strict.ts`, loaded late), `node-messages.ts`, `generated/`;
- `net.Socket` (`socket.ts`), whom it connects to (`socket-peer.ts`), its bytes read as HTTP/1.1 (`wire.ts`, `wire-line.ts`): a request may take the socket for its exchange;
- one exchange over a transport (`exchange.ts`, `registry-route.ts`, `decoded-headers.ts`), a WebSocket upgrade (`*upgrade*.ts`, `sha1.ts`);
- `node:http`'s tables (`methods.ts`, `status-codes.ts`) and its module object (`index.ts`).

Not: `net.Server`, ports and paths, the bytes between two programs (`../net.ts`, `../registry.ts`, `../pipe.ts`), frames between realms and the preview (`../cross-realm`), `ws` (`../ws`).
