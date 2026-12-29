- **Added:** a login of a program holds in the preview, COI and no-COI: its pages' requests, redirects and WebSockets carry
  the project's cookies as on `http://localhost` (express-session, passport, Koa, Auth.js, Next `cookies()`, socket.io). Not yet:
  `document.cookie`, and a reload of the host page logs out (ADR-0732).
- `bridgeCrossRealmPreview` takes `project`: bridges given one object share their cookies.
- **Changed:** a WebSocket of a preview page reaches its server through the page that bridges the port: without
  `bridgeCrossRealmPreview` for that port the socket stays `CONNECTING`.
