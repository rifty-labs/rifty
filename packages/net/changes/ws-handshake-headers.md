- **Fixed:** a WebSocket handshake between programs of a project carries its headers both ways, in COI and
  no-COI: the server reads the client's `Authorization`, `Cookie`, `Origin`, `Host` and its own headers
  (`ws` `headers`, socket.io `extraHeaders`), the client reads `Set-Cookie` and the rest of the 101.
  They were dropped without a word.
- **Fixed:** a server that refuses a WebSocket (`401` with a body or without, `verifyClient`,
  `allowRequest`) is heard as in Node: `'response'` / `'unexpected-response'` with the status, headers
  and body. A server without an `'upgrade'` listener answers the request as any other. Headers past
  16 KB get 431.
