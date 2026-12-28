- **Added:** a login of a program holds in the preview, COI and no-COI: its pages' requests, redirects and WebSockets carry
  the project's cookies as on `http://localhost` (express-session, passport, Koa, Auth.js, Next `cookies()`, socket.io). Not yet:
  `document.cookie`, and a reload of the host page logs out (ADR-0732).
